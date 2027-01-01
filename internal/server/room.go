package server

import (
	"slices"
	"time"

	"github.com/coder/websocket"
)

type stroke struct {
	strokeView
	author *participant
}

// participant живёт дольше соединения: пока участник в сети
// или пока на холсте есть его штрихи и баблы.
type participant struct {
	userInfo
	key     string
	conn    *client   // nil, если не в сети
	strokes []*stroke // по возрастанию n
	open    *stroke   // незаконченный штрих
	abandon *time.Timer

	typing      *bubble // чей текст сейчас правит
	typingTimer *time.Timer
	removed     *bubble // последний удалённый им бабл, для restore
}

// room — состояние комнаты. Все поля ниже cmds принадлежат горутине run,
// остальные обращаются к ним только через do.
type room struct {
	lim     *Limits
	sheet   string
	cmds    chan func() // без буфера: принятая команда всегда выполнится
	quit    chan struct{}
	stopped chan struct{}

	seq      int
	lastN    int
	lastUser int
	points   int
	strokes  []*stroke // по возрастанию n
	byID     map[string]*stroke
	bubbles  []*bubble               // по возрастанию n
	people   map[string]*participant // по key
	online   []*participant
	empty    *time.Timer
}

func newRoom(lim *Limits, sheet string) *room {
	return &room{
		lim:     lim,
		sheet:   sheet,
		cmds:    make(chan func()),
		quit:    make(chan struct{}),
		stopped: make(chan struct{}),
		byID:    map[string]*stroke{},
		people:  map[string]*participant{},
		empty:   time.NewTimer(lim.EmptyRoom),
	}
}

// run выполняет команды, пока комната не опустеет надолго или не закроется quit.
func (r *room) run() {
	defer close(r.stopped)
	defer r.empty.Stop()
	tick := time.NewTicker(r.lim.TickInterval)
	defer tick.Stop()
	for {
		select {
		case f := <-r.cmds:
			f()
		case <-tick.C:
			r.broadcast(tickMsg{"tick", r.seq}, nil, false)
		case <-r.empty.C:
			return
		case <-r.quit:
			for _, p := range r.online {
				p.conn.close(closeShutdown)
			}
			return
		}
	}
}

// do передаёт команду горутине комнаты. false — комнаты больше нет.
func (r *room) do(f func()) bool {
	select {
	case r.cmds <- f:
		return true
	case <-r.stopped:
		return false
	}
}

// join впускает клиента. Ненулевой код означает отказ.
func (r *room) join(c *client) (*snapshot, websocket.StatusCode) {
	type result struct {
		snap *snapshot
		code websocket.StatusCode
	}
	res := make(chan result, 1)
	if !r.do(func() {
		snap, code := r.admit(c)
		res <- result{snap, code}
	}) {
		return nil, closeNoRoom
	}
	got := <-res
	return got.snap, got.code
}

func (r *room) leave(c *client) {
	r.do(func() {
		if r.current(c) {
			r.detach(c.part)
		}
	})
}

// current отсекает сообщения вытесненных и уже отключённых соединений.
func (r *room) current(c *client) bool { return c.part != nil && c.part.conn == c }

func (r *room) admit(c *client) (*snapshot, websocket.StatusCode) {
	p := r.people[c.key]
	if p != nil && p.conn != nil {
		// Та же личность в новом соединении: место и user сохраняются.
		p.conn.close(closeReplaced)
		r.removeOnline(p)
		r.unlock(p)
		if name := cleanName(c.name, p.User, r.lim.NameLength); name != p.Name {
			p.Name = name
			r.broadcast(renameEvent{"rename", r.nextSeq(), p.User, name}, nil, false)
		}
	} else {
		if len(r.online) >= r.lim.UsersPerRoom {
			return nil, closeRoomFull
		}
		if p == nil {
			r.lastUser++
			p = &participant{key: c.key, userInfo: userInfo{User: r.lastUser, Hue: -1}}
			r.people[c.key] = p
		}
		p.Name = cleanName(c.name, p.User, r.lim.NameLength)
		p.Hue = r.freeHue(p.Hue)
		r.broadcast(joinEvent{"join", r.nextSeq(), p.userInfo}, nil, false)
	}
	if p.abandon != nil {
		p.abandon.Stop()
		p.abandon = nil
	}
	p.conn = c
	c.part = p
	r.online = append(r.online, p)
	r.empty.Stop()
	return r.snapshot(p), 0
}

// snapshot вызывается в том же шаге, что и добавление в online: события
// до него уже в снимке, все следующие попадут в очередь клиента.
func (r *room) snapshot(p *participant) *snapshot {
	users := make([]userInfo, len(r.online))
	for i, o := range r.online {
		users[i] = o.userInfo
	}
	// Точки только дописываются в конец, поэтому копии заголовков срезов
	// можно читать из другой горутины, пока штрих дорисовывают.
	views := make([]strokeView, len(r.strokes))
	for i, s := range r.strokes {
		views[i] = s.strokeView
	}
	snap := &snapshot{
		welcome: encode(welcomeMsg{"welcome", protocolVersion, r.seq, p.User, len(views), r.sheet, users}),
		strokes: views,
	}
	if len(r.bubbles) > 0 {
		snap.bubbles = encode(r.bubblesMsg())
	}
	return snap
}

func (r *room) bubblesMsg() bubblesMsg {
	list := make([]bubbleView, len(r.bubbles))
	for i, b := range r.bubbles {
		list[i] = b.bubbleView
	}
	return bubblesMsg{"bubbles", list}
}

func (r *room) freeHue(prefer int) int {
	taken := func(h int) bool {
		return slices.ContainsFunc(r.online, func(p *participant) bool { return p.Hue == h })
	}
	if prefer >= 0 && !taken(prefer) {
		return prefer
	}
	h := 0
	for taken(h) {
		h++
	}
	return h
}

func (r *room) removeOnline(p *participant) {
	p.conn = nil
	r.online = slices.DeleteFunc(r.online, func(o *participant) bool { return o == p })
}

func (r *room) detach(p *participant) {
	r.removeOnline(p)
	if s := p.open; s != nil {
		var t *time.Timer
		t = time.AfterFunc(r.lim.AbandonedStroke, func() {
			r.do(func() {
				if p.abandon == t { // автор не вернулся
					p.abandon = nil
					r.finish(s)
				}
			})
		})
		p.abandon = t
	}
	r.unlock(p)
	r.forget(p)
	if p.removed != nil {
		// Вернуть удалённое можно ещё столько же, сколько ждём автора штриха.
		time.AfterFunc(r.lim.AbandonedStroke, func() {
			r.do(func() {
				if p.conn == nil {
					p.removed = nil
					r.forget(p)
				}
			})
		})
	}
	if len(r.online) == 0 {
		r.empty.Reset(r.lim.EmptyRoom)
	}
	r.broadcast(leaveEvent{"leave", r.nextSeq(), p.User}, nil, false)
}

func (r *room) kick(p *participant, code websocket.StatusCode) {
	p.conn.close(code)
	r.detach(p)
}

func (r *room) nextSeq() int {
	r.seq++
	return r.seq
}

// broadcast рассылает сообщение всем, кроме skip. Не успевающие отключаются
// после рассылки, чтобы событие об их уходе у всех шло следующим.
func (r *room) broadcast(msg any, skip *participant, optional bool) {
	if len(r.online) == 0 {
		return
	}
	b := encode(msg)
	var slow []*participant
	for _, p := range r.online {
		if p != skip && !p.conn.out.push(b, optional) {
			slow = append(slow, p)
		}
	}
	for _, p := range slow {
		if p.conn != nil { // мог отключиться при вложенной рассылке
			r.kick(p, closeSlow)
		}
	}
}

func (r *room) reject(p *participant, m *inbound, reason string) {
	if p.conn != nil && !p.conn.out.push(encode(rejectMsg{"reject", m.T, m.ID, reason}), false) {
		r.kick(p, closeSlow)
	}
}

func (r *room) handle(c *client, m *inbound) {
	if !r.current(c) {
		return
	}
	p := c.part
	switch m.T {
	case "begin":
		r.begin(p, m)
	case "append":
		if s := r.byID[m.ID]; s != nil {
			r.append(p, s, m, *m.From)
		}
	case "end":
		if s := r.byID[m.ID]; s == nil {
			return
		} else if s.author != p {
			r.reject(p, m, reasonNotYours)
		} else if !s.Done {
			r.finish(s)
		}
	case "undo":
		r.undo(p, m)
	case "bubble", "place", "lock", "unlock", "text", "remove", "restore":
		r.handleBubble(p, m)
	case "rename":
		if name := cleanName(*m.Name, p.User, r.lim.NameLength); name != p.Name {
			p.Name = name
			r.broadcast(renameEvent{"rename", r.nextSeq(), p.User, name}, nil, false)
		}
	case "cursor":
		msg := cursorMsg{T: "cursor", User: p.User}
		if m.points != nil {
			msg.At = &m.points
		}
		r.broadcast(msg, p, true)
	}
}

func (r *room) begin(p *participant, m *inbound) {
	if s := r.byID[m.ID]; s != nil {
		if s.author != p {
			r.reject(p, m, reasonIDTaken)
		} else {
			r.append(p, s, m, 0) // повтор после обрыва
		}
		return
	}
	if p.open != nil {
		r.kick(p, closeBadMessage)
		return
	}
	if m.Frame > sheets[r.sheet] {
		r.kick(p, closeBadMessage)
		return
	}
	if r.findBubble(m.ID) != nil {
		r.reject(p, m, reasonIDTaken)
		return
	}
	n := m.points.count()
	if len(r.strokes) >= r.lim.StrokesPerRoom {
		r.reject(p, m, reasonStrokes)
		return
	}
	if n > r.lim.PointsPerStroke || r.points+n > r.lim.PointsPerRoom {
		r.reject(p, m, reasonPoints)
		return
	}
	r.lastN++
	s := &stroke{author: p, strokeView: strokeView{
		N: r.lastN, ID: m.ID, User: p.User, Tool: m.Tool, Color: *m.Color, Size: *m.Size, Frame: m.Frame, Pts: m.points, W: m.widths,
	}}
	r.strokes = append(r.strokes, s)
	r.byID[s.ID] = s
	p.strokes = append(p.strokes, s)
	p.open = s
	r.points += n
	r.broadcast(beginEvent{"begin", r.nextSeq(), s.N, s.User, s.ID, s.Tool, s.Color, s.Size, s.Frame, m.points, m.widths}, nil, false)
}

func (r *room) append(p *participant, s *stroke, m *inbound, from int) {
	have := s.Pts.count()
	switch {
	case s.author != p:
		r.reject(p, m, reasonNotYours)
		return
	case s.Done:
		return
	case from > have || (s.Tool == toolPen) != (len(m.widths) > 0):
		r.kick(p, closeBadMessage)
		return
	case from+m.points.count() <= have:
		return // всё уже известно
	}
	fresh := m.points[(have-from)*2:]
	n := fresh.count()
	if have+n > r.lim.PointsPerStroke || r.points+n > r.lim.PointsPerRoom {
		r.finish(s)
		r.reject(p, m, reasonPoints)
		return
	}
	s.Pts = append(s.Pts, fresh...)
	var width widths
	if s.Tool == toolPen {
		width = m.widths[have-from:]
		s.W = append(s.W, width...)
	}
	r.points += n
	r.broadcast(appendEvent{"append", r.nextSeq(), s.ID, have, fresh, width}, nil, false)
}

func (r *room) finish(s *stroke) {
	s.Done = true
	s.author.open = nil
	r.broadcast(strokeEvent{"end", r.nextSeq(), s.ID}, nil, false)
}

func (r *room) undo(p *participant, m *inbound) {
	if b := r.findBubble(m.ID); b != nil {
		r.undoBubble(p, m, b)
		return
	}
	s := r.byID[m.ID]
	switch {
	case s == nil:
		r.reject(p, m, reasonNotFound)
		return
	case s.author != p:
		r.reject(p, m, reasonNotYours)
		return
	case p.strokes[len(p.strokes)-1] != s || r.newerBubble(p, s.N):
		r.reject(p, m, reasonNotLast)
		return
	}
	p.strokes[len(p.strokes)-1] = nil
	p.strokes = p.strokes[:len(p.strokes)-1]
	if p.open == s {
		p.open = nil
	}
	i, _ := slices.BinarySearchFunc(r.strokes, s.N, func(o *stroke, n int) int { return o.N - n })
	r.strokes = slices.Delete(r.strokes, i, i+1)
	delete(r.byID, s.ID)
	r.points -= s.Pts.count()
	r.broadcast(strokeEvent{"undo", r.nextSeq(), s.ID}, nil, false)
}
