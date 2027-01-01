package server

import (
	"context"
	"sync"
	"time"

	"github.com/coder/websocket"
)

// outbox — ограниченная очередь на отправку одному клиенту.
// Комната кладёт в неё без ожидания, забирает горутина записи.
type outbox struct {
	lim  *Limits
	wake chan struct{}

	mu       sync.Mutex
	items    [][]byte
	bytes    int
	snapSent bool
	loading  bool // действует увеличенный лимит
}

func newOutbox(lim *Limits) *outbox {
	return &outbox{lim: lim, wake: make(chan struct{}, 1), loading: true}
}

// push возвращает false при переполнении. Необязательное сообщение
// при заполненной наполовину очереди пропускается.
func (o *outbox) push(b []byte, optional bool) bool {
	o.mu.Lock()
	defer o.mu.Unlock()
	if optional && len(o.items) >= o.lim.SendQueue/2 {
		return true
	}
	max := o.lim.SendQueue
	if o.loading {
		max = o.lim.LoadingSendQueue
	}
	if len(o.items) >= max || o.bytes+len(b) > o.lim.SendQueueBytes {
		return false
	}
	o.items = append(o.items, b)
	o.bytes += len(b)
	select {
	case o.wake <- struct{}{}:
	default:
	}
	return true
}

func (o *outbox) pop() ([]byte, bool) {
	o.mu.Lock()
	defer o.mu.Unlock()
	if o.snapSent && len(o.items) <= o.lim.SendQueue/2 {
		o.loading = false
	}
	if len(o.items) == 0 {
		return nil, false
	}
	b := o.items[0]
	o.items[0] = nil
	o.items = o.items[1:]
	o.bytes -= len(b)
	return b, true
}

func (o *outbox) snapshotSent() {
	o.mu.Lock()
	o.snapSent = true
	o.mu.Unlock()
}

func (o *outbox) isLoading() bool {
	o.mu.Lock()
	defer o.mu.Unlock()
	return o.loading
}

// client — одно соединение WebSocket.
type client struct {
	ws   *websocket.Conn
	lim  *Limits
	key  string
	name string
	out  *outbox

	// part принадлежит горутине комнаты.
	part *participant

	ctx         context.Context // всё соединение
	cancel      context.CancelFunc
	writeCtx    context.Context // только запись
	cancelWrite context.CancelFunc

	closeOnce sync.Once
	closing   chan struct{}
	closeCode websocket.StatusCode
}

func newClient(ws *websocket.Conn, lim *Limits, key, name string) *client {
	c := &client{ws: ws, lim: lim, key: key, name: name, out: newOutbox(lim), closing: make(chan struct{})}
	c.ctx, c.cancel = context.WithCancel(context.Background())
	c.writeCtx, c.cancelWrite = context.WithCancel(c.ctx)
	return c
}

// close просит закрыть соединение и не ждёт. Если запись зависла,
// через CloseGrace она обрывается.
func (c *client) close(code websocket.StatusCode) {
	c.closeOnce.Do(func() {
		c.closeCode = code
		close(c.closing)
		time.AfterFunc(c.lim.CloseGrace, c.cancelWrite)
	})
}

// run обслуживает соединение до его закрытия.
func (c *client) run(r *room, snap *snapshot) {
	var wg sync.WaitGroup
	wg.Go(func() { c.writeLoop(snap) })
	wg.Go(c.pingLoop)
	if code := c.readLoop(r); code != 0 {
		c.close(code)
	} else {
		c.cancel()
	}
	wg.Wait()
}

func (c *client) write(b []byte) error {
	ctx, cancel := context.WithTimeout(c.writeCtx, c.lim.WriteTimeout)
	defer cancel()
	return c.ws.Write(ctx, websocket.MessageText, b)
}

func (c *client) writeLoop(snap *snapshot) {
	defer c.cancel()
	loading := time.AfterFunc(c.lim.LoadingTimeout, func() {
		if c.out.isLoading() {
			c.close(closeSlow)
		}
	})
	defer loading.Stop()

	err := snap.send(c.lim.SnapshotBytes, func(b []byte) error {
		select {
		case <-c.closing:
			return context.Canceled
		default:
			return c.write(b)
		}
	})
	if err == nil {
		c.out.snapshotSent()
	}
	for err == nil {
		select {
		case <-c.closing:
			err = context.Canceled
			continue
		default:
		}
		if b, ok := c.out.pop(); ok {
			err = c.write(b)
			continue
		}
		select {
		case <-c.out.wake:
		case <-c.closing:
		case <-c.ctx.Done():
			err = c.ctx.Err()
		}
	}
	select {
	case <-c.closing:
		c.ws.Close(c.closeCode, "")
	default:
	}
}

func (c *client) pingLoop() {
	t := time.NewTicker(c.lim.PingInterval)
	defer t.Stop()
	for {
		select {
		case <-c.ctx.Done():
			return
		case <-t.C:
		}
		if c.out.isLoading() {
			continue // за загрузкой следят WriteTimeout и LoadingTimeout
		}
		ctx, cancel := context.WithTimeout(c.ctx, c.lim.PingTimeout)
		err := c.ws.Ping(ctx)
		cancel()
		if err != nil {
			c.cancel()
			return
		}
	}
}

// readLoop возвращает код, с которым надо закрыть соединение,
// или 0, если оно уже закрыто.
func (c *client) readLoop(r *room) websocket.StatusCode {
	tokens, last := c.lim.MessageBurst, time.Now()
	for {
		typ, data, err := c.ws.Read(c.ctx)
		if err != nil {
			return 0
		}
		now := time.Now()
		tokens = min(c.lim.MessageBurst, tokens+now.Sub(last).Seconds()*c.lim.MessageRate)
		last = now
		if tokens < 1 {
			return closeRate
		}
		tokens--
		if typ != websocket.MessageText {
			return closeBadMessage
		}
		m, err := parseInbound(data, c.lim)
		if err != nil {
			return closeBadMessage
		}
		if m.T == "ping" {
			// Ответ идёт через общую очередь: он подтверждает, что доходят и события.
			if !c.out.push([]byte(`{"t":"pong"}`), false) {
				return closeSlow
			}
			continue
		}
		if !r.do(func() { r.handle(c, m) }) {
			return closeNoRoom
		}
	}
}
