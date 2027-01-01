package server

import (
	"bytes"
	"context"
	"net/http"
	"regexp"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/coder/websocket"
)

func TestJoinMidStroke(t *testing.T) {
	t.Parallel()
	e := newEnv(t, testLimits())
	code := e.newRoom()
	a := e.join(code, hex(1), "Аня")
	a.begin(hex(10), 1, 1)
	a.append(hex(10), 1, 2, 2, 3.5, 3)
	a.wait("три точки", func() bool { return a.strokes[hex(10)] != nil && len(a.strokes[hex(10)].Pts) == 6 })

	b := e.join(code, hex(2), "Борис")
	got := b.list()
	if len(got) != 1 || got[0].Done {
		t.Fatalf("новичок должен видеть один незаконченный штрих: %+v", got)
	}
	mustEqual(t, "точки в снимке", got[0].Pts, []float64{1, 1, 2, 2, 3.5, 3})

	a.append(hex(10), 3, 4, 4)
	a.op("end", hex(10))
	b.wait("конец штриха", func() bool { return b.strokes[hex(10)].Done })
	mustEqual(t, "точки в конце", b.list()[0].Pts, []float64{1, 1, 2, 2, 3.5, 3, 4, 4})
	e.converge(code, a, b)
}

func TestUndoRules(t *testing.T) {
	t.Parallel()
	e := newEnv(t, testLimits())
	code := e.newRoom()
	a, b := e.join(code, hex(1), "Аня"), e.join(code, hex(2), "Борис")
	a.draw(hex(10), 1, 1)
	a.draw(hex(11), 2, 2)
	b.draw(hex(20), 3, 3)

	b.op("undo", hex(11))
	b.waitReject("undo:not_yours")
	b.op("end", hex(11))
	b.waitReject("end:not_yours")
	b.append(hex(11), 1, 5, 5)
	b.waitReject("append:not_yours")
	b.op("undo", hex(99))
	b.waitReject("undo:not_found")
	a.op("undo", hex(10))
	a.waitReject("undo:not_last")
	if n := len(e.serverStrokes(code)); n != 3 {
		t.Fatalf("после отказов осталось %d штрихов из 3", n)
	}

	// Чужой более поздний штрих отмене своего не мешает.
	a.op("undo", hex(11))
	b.wait("отмена видна другому", func() bool { return b.strokes[hex(11)] == nil })
	a.op("undo", hex(11)) // повтор не трогает следующий штрих
	a.waitReject("undo:not_found")
	if n := len(e.serverStrokes(code)); n != 2 {
		t.Fatalf("осталось %d штрихов, нужно 2", n)
	}
	e.converge(code, a, b)
}

func TestRepeatedIDIsNotDuplicated(t *testing.T) {
	t.Parallel()
	e := newEnv(t, testLimits())
	code := e.newRoom()
	a, b := e.join(code, hex(1), "Аня"), e.join(code, hex(2), "Борис")
	a.begin(hex(10), 1, 1, 2, 2)
	a.begin(hex(10), 1, 1, 2, 2)           // точный повтор
	a.begin(hex(10), 1, 1, 2, 2, 3, 3)     // повтор с новой точкой
	a.append(hex(10), 1, 2, 2, 3, 3, 4, 4) // перекрытие
	a.append(hex(10), 0, 1, 1)             // целиком известное
	a.op("end", hex(10))
	a.op("end", hex(10))
	a.begin(hex(10), 1, 1, 2, 2) // повтор уже законченного
	b.wait("конец", func() bool { return b.strokes[hex(10)] != nil && b.strokes[hex(10)].Done })
	b.begin(hex(10), 9, 9)
	b.waitReject("begin:id_taken")

	got := e.serverStrokes(code)
	if len(got) != 1 {
		t.Fatalf("штрихов %d, нужен 1", len(got))
	}
	mustEqual(t, "точки", got[0].Pts, []float64{1, 1, 2, 2, 3, 3, 4, 4})
	e.converge(code, a, b)
}

func TestSlowClientIsDropped(t *testing.T) {
	t.Parallel()
	lim := testLimits()
	lim.SendQueue, lim.LoadingSendQueue = 64, 64
	lim.PointsPerRoom, lim.PointsPerStroke = 1e8, 1e8
	e := newEnv(t, lim)
	code := e.newRoom()
	a := e.join(code, hex(1), "Быстрый")
	slow := e.connect(code, hex(2), "Медленный") // ничего не читает
	a.wait("вход медленного", func() bool { return len(a.users) == 2 })

	pts := line(1, 400)
	a.begin(hex(10), pts...)
	a.wait("начало штриха", func() bool { return a.strokes[hex(10)] != nil })
	dropped := false
	var worst time.Duration
	for sent := 1; sent < 20_000 && !dropped; sent++ {
		start := time.Now()
		a.append(hex(10), sent*400, pts...)
		a.wait("своё подтверждение", func() bool {
			dropped = len(a.users) == 1
			return len(a.strokes[hex(10)].Pts) >= (sent+1)*800
		})
		worst = max(worst, time.Since(start))
	}
	if !dropped {
		t.Fatal("медленный клиент не отключён")
	}
	if worst > 2*time.Second {
		t.Fatalf("быстрый клиент ждал %v", worst)
	}
	// Соединение действительно закрыто, а не только убрано из списка.
	slow.start()
	slow.wait("обрыв медленного", func() bool { return slow.closed != 0 })
}

func TestReplacedBySecondTab(t *testing.T) {
	t.Parallel()
	lim := testLimits()
	lim.UsersPerRoom = 2 // комната заполнена, но место своё
	e := newEnv(t, lim)
	code := e.newRoom()
	other := e.join(code, hex(2), "Борис")
	old := e.join(code, hex(1), "Аня")
	old.draw(hex(10), 1, 1)
	old.begin(hex(11), 2, 2)
	other.wait("второй штрих", func() bool { return other.strokes[hex(11)] != nil })
	seq := other.seq

	fresh := e.join(code, hex(1), "Аня")
	old.waitClosed(closeReplaced)
	if fresh.you != old.you {
		t.Fatalf("user сменился: %d и %d", old.you, fresh.you)
	}
	// Новая вкладка продолжает незаконченный штрих и отменяет старые.
	fresh.append(hex(11), 1, 3, 3)
	fresh.op("end", hex(11))
	fresh.op("undo", hex(11))
	fresh.op("undo", hex(10))
	other.wait("обе отмены", func() bool { return len(other.strokes) == 0 })
	if len(other.users) != 2 || other.seq != seq+4 {
		t.Fatalf("остальные не должны видеть вход и выход: %v, seq %d → %d", other.users, seq, other.seq)
	}

	// «Продолжить здесь» в первой вкладке вытесняет вторую.
	again := e.join(code, hex(1), "Аня")
	fresh.waitClosed(closeReplaced)
	e.converge(code, other, again)
}

func TestAbandonedStrokeIsFinished(t *testing.T) {
	t.Parallel()
	lim := testLimits()
	lim.AbandonedStroke = 150 * time.Millisecond
	e := newEnv(t, lim)
	code := e.newRoom()
	a, b := e.join(code, hex(1), "Аня"), e.join(code, hex(2), "Борис")
	a.begin(hex(10), 1, 1, 2, 2)
	b.wait("штрих", func() bool { return b.strokes[hex(10)] != nil })
	a.ws.CloseNow()
	b.wait("выход автора", func() bool { return len(b.users) == 1 })
	b.wait("сервер закончил штрих", func() bool { return b.strokes[hex(10)].Done })

	// Автор вернулся позже: точки в старый штрих не попадают, остаток идёт новым.
	a = e.join(code, hex(1), "Аня")
	a.append(hex(10), 2, 3, 3)
	a.draw(hex(11), 2, 2, 3, 3)
	got := e.serverStrokes(code)
	if len(got) != 2 {
		t.Fatalf("штрихов %d, нужно 2", len(got))
	}
	mustEqual(t, "старый штрих", got[0].Pts, []float64{1, 1, 2, 2})
	mustEqual(t, "продолжение", got[1].Pts, []float64{2, 2, 3, 3})
	a.op("undo", hex(11))
	a.op("undo", hex(10))
	b.wait("отмены", func() bool { return len(b.strokes) == 0 })
	e.converge(code, a, b)
}

func TestReturnInTimeContinuesStroke(t *testing.T) {
	t.Parallel()
	lim := testLimits()
	lim.AbandonedStroke = time.Second
	e := newEnv(t, lim)
	code := e.newRoom()
	a, b := e.join(code, hex(1), "Аня"), e.join(code, hex(2), "Борис")
	a.begin(hex(10), 1, 1)
	b.wait("штрих", func() bool { return b.strokes[hex(10)] != nil })
	a.ws.CloseNow()
	b.wait("выход автора", func() bool { return len(b.users) == 1 })
	a = e.join(code, hex(1), "Аня")
	time.Sleep(1500 * time.Millisecond) // старый отсчёт не должен сработать
	a.append(hex(10), 1, 2, 2)
	b.wait("продолжение", func() bool { return len(b.strokes[hex(10)].Pts) == 4 })
	if b.list()[0].Done {
		t.Fatal("штрих закончен, хотя автор вернулся")
	}
	e.converge(code, a, b)
}

// Комната на рабочих лимитах: 5000 штрихов, 500 000 точек. Новичок не читает,
// пока остальные рисуют больше, чем вмещает обычная очередь.
func TestJoinRoomFilledToLimits(t *testing.T) {
	t.Parallel()
	lim := testLimits()
	e := newEnv(t, lim)
	code := e.newRoom()
	a := e.join(code, hex(1), "Аня")
	for i := range lim.StrokesPerRoom {
		id := hex(1000 + i)
		a.begin(id, line(i, 100)...)
		a.op("end", id)
		if i%200 == 199 {
			a.wait("подтверждения", func() bool { return len(a.strokes) == i+1 && a.strokes[id].Done })
		}
	}
	a.begin(hex(1), 1, 1)
	a.waitReject("begin:strokes_limit")

	b := e.connect(code, hex(2), "Борис")
	a.wait("вход новичка", func() bool { return len(a.users) == 2 })
	before := a.seq
	last := hex(1000 + lim.StrokesPerRoom - 1)
	for i := range lim.SendQueue/3 + 200 {
		id := hex(100_000 + i)
		a.op("undo", last)
		a.begin(id, line(i, 100)...)
		a.op("end", id)
		last = id
		if i%200 == 199 {
			a.wait("подтверждения", func() bool { return a.strokes[id] != nil && a.strokes[id].Done })
		}
	}
	a.wait("последний штрих", func() bool { return a.strokes[last] != nil && a.strokes[last].Done })
	if n := a.seq - before; n <= lim.SendQueue {
		t.Fatalf("событий %d, а нужно больше обычной очереди %d", n, lim.SendQueue)
	}

	b.start()
	b.wait("загрузка", func() bool { return b.ready })
	e.converge(code, a, b)
	if b.count != lim.StrokesPerRoom || b.parts < 10 || b.maxPart > 140<<10 {
		t.Fatalf("штрихов %d, частей %d, наибольшая %d байт", b.count, b.parts, b.maxPart)
	}
	t.Logf("снимок: %d штрихов, %d частей, наибольшая %d КиБ; событий за время загрузки: %d",
		b.count, b.parts, b.maxPart>>10, a.seq-before)
}

func TestLoadingQueueReturnsToNormalLimit(t *testing.T) {
	t.Parallel()
	lim := testLimits()
	lim.SendQueue, lim.LoadingSendQueue = 4, 10
	o := newOutbox(&lim)
	push := func(n int) (ok int) {
		for range n {
			if o.push([]byte("x"), false) {
				ok++
			}
		}
		return ok
	}
	if n := push(20); n != 10 {
		t.Fatalf("при загрузке вместилось %d, нужно 10", n)
	}
	o.snapshotSent()
	for range 10 {
		o.pop()
	}
	if o.isLoading() {
		t.Fatal("очередь пуста, а загрузка не закончена")
	}
	if n := push(20); n != 4 {
		t.Fatalf("после загрузки вместилось %d, нужно 4", n)
	}
	if !o.push([]byte("x"), true) {
		t.Fatal("курсор при заполненной очереди пропускается, а не отключает")
	}
}

func TestLoadingTimeout(t *testing.T) {
	t.Parallel()
	lim := testLimits()
	lim.LoadingTimeout, lim.CloseGrace = 500*time.Millisecond, 50*time.Millisecond
	lim.PointsPerRoom = 1e8
	e := newEnv(t, lim)
	code := e.newRoom()
	a := e.join(code, hex(1), "Аня")
	for i := range 2500 { // около 16 МБ, больше сетевых буферов системы
		a.begin(hex(1000+i), line(i, 500)...)
		a.op("end", hex(1000+i))
		if i%200 == 199 {
			a.wait("подтверждения", func() bool { return len(a.strokes) == i+1 })
		}
	}
	e.connect(code, hex(2), "Не читает")
	a.wait("вход", func() bool { return a.users[2].User == 2 })
	a.wait("отключение", func() bool { return len(a.users) == 1 })
}

func TestStrokesLimitFreedByUndo(t *testing.T) {
	t.Parallel()
	lim := testLimits()
	lim.StrokesPerRoom = 2
	e := newEnv(t, lim)
	code := e.newRoom()
	a, b := e.join(code, hex(1), "Аня"), e.join(code, hex(2), "Борис")
	a.draw(hex(10), 1, 1)
	a.draw(hex(11), 2, 2)
	b.begin(hex(20), 3, 3)
	b.append(hex(20), 1, 4, 4) // было в пути, пропускается молча
	b.op("end", hex(20))
	b.waitReject("begin:strokes_limit")
	if n := len(e.serverStrokes(code)); n != 2 {
		t.Fatalf("после отказа %d штрихов, нужно 2", n)
	}
	a.op("undo", hex(11))
	b.wait("отмена", func() bool { return len(b.strokes) == 1 })
	b.draw(hex(20), 3, 3) // тот же id после отказа годится
	e.converge(code, a, b)
}

func TestPointsLimitFreedByUndo(t *testing.T) {
	t.Parallel()
	lim := testLimits()
	lim.PointsPerRoom, lim.PointsPerStroke = 10, 6
	e := newEnv(t, lim)
	code := e.newRoom()
	a := e.join(code, hex(1), "Аня")

	// Лимит штриха: принятое остаётся, сервер сам заканчивает штрих.
	a.begin(hex(10), line(1, 5)...)
	a.append(hex(10), 5, line(2, 2)...)
	a.waitReject("append:points_limit")
	got := e.serverStrokes(code)
	if len(got) != 1 || !got[0].Done || len(got[0].Pts) != 10 {
		t.Fatalf("принятые точки должны остаться: %+v", got)
	}

	// Лимит комнаты.
	a.draw(hex(11), line(3, 5)...)
	a.begin(hex(12), 1, 1)
	a.waitReject("begin:points_limit")
	a.op("undo", hex(11))
	a.wait("отмена", func() bool { return len(a.strokes) == 1 })
	a.draw(hex(12), line(4, 5)...) // освободились ровно пять точек
	a.begin(hex(13), 1, 1)
	a.waitReject("begin:points_limit")
	e.converge(code, a)
}

func TestUsersLimit(t *testing.T) {
	t.Parallel()
	e := newEnv(t, testLimits())
	code := e.newRoom()
	hues := map[int]bool{}
	var people []*tc
	for i := range 10 {
		c := e.join(code, hex(i+1), "")
		hues[c.users[c.you].Hue] = true
		people = append(people, c)
	}
	if len(hues) != 10 {
		t.Fatalf("цвета курсоров повторяются: %v", hues)
	}
	e.connect(code, hex(50), "").start().waitClosed(closeRoomFull)
	people[0].ws.CloseNow()
	people[9].wait("выход", func() bool { return len(people[9].users) == 9 })
	e.join(code, hex(50), "") // место освободилось
}

func TestMessageLimits(t *testing.T) {
	t.Parallel()
	lim := testLimits()
	lim.MessageRate, lim.MessageBurst = 60, 120
	e := newEnv(t, lim)
	code := e.newRoom()

	big := e.join(code, hex(1), "")
	big.sendRaw(websocket.MessageText, bytes.Repeat([]byte(" "), int(lim.MessageBytes)+1))
	big.waitClosed(websocket.StatusMessageTooBig)

	fast := e.join(code, hex(2), "")
	for range 400 {
		if fast.sendRaw(websocket.MessageText, []byte(`{"t":"cursor","at":null}`)) != nil {
			break
		}
	}
	fast.waitClosed(closeRate)

	normal := e.join(code, hex(3), "")
	for range 60 { // 50 в секунду
		normal.send(map[string]any{"t": "cursor", "at": nil})
		time.Sleep(20 * time.Millisecond)
	}
	normal.draw(hex(10), 1, 1)
}

func TestInvalidMessages(t *testing.T) {
	t.Parallel()
	e := newEnv(t, testLimits())
	code := e.newRoom()
	id := `"id":"` + hex(10) + `"`
	brush := `{"t":"begin",` + id + `,"tool":"marker","color":0,"size":0,"pts":`
	many := brush + "[" + strings.TrimSuffix(strings.Repeat("1,1,", 501), ",") + "]}"
	for name, msg := range map[string]string{
		"не JSON":              `{`,
		"неизвестный тип":      `{"t":"clear"}`,
		"повторный hello":      `{"t":"hello","v":3}`,
		"короткий id":          `{"t":"end","id":"ab"}`,
		"id не hex":            `{"t":"end","id":"` + strings.Repeat("Z", 32) + `"}`,
		"нет точек":            brush + `[]}`,
		"нечётное число":       brush + `[1,2,3]}`,
		"x за краем":           brush + `[1600.1,0]}`,
		"y за краем":           brush + `[0,1000.1]}`,
		"минус":                brush + `[-1,0]}`,
		"переполнение":         brush + `[1e999,0]}`,
		"501 точка":            many,
		"нет цвета":            `{"t":"begin",` + id + `,"tool":"marker","size":0,"pts":[1,1]}`,
		"чужой цвет":           `{"t":"begin",` + id + `,"tool":"marker","color":16777216,"size":0,"pts":[1,1]}`,
		"чужая толщина":        `{"t":"begin",` + id + `,"tool":"marker","color":0,"size":3,"pts":[1,1]}`,
		"чужой инструмент":     `{"t":"begin",` + id + `,"tool":"fill","color":0,"size":0,"pts":[1,1]}`,
		"ластик с цветом":      `{"t":"begin",` + id + `,"tool":"eraser","color":1,"size":0,"pts":[1,1]}`,
		"перо без толщины":     `{"t":"begin",` + id + `,"tool":"pen","color":0,"size":0,"pts":[1,1]}`,
		"толщин меньше точек":  `{"t":"begin",` + id + `,"tool":"pen","color":0,"size":0,"pts":[1,1,2,2],"w":[5]}`,
		"толщина больше 100":   `{"t":"begin",` + id + `,"tool":"pen","color":0,"size":0,"pts":[1,1],"w":[101]}`,
		"дробная толщина":      `{"t":"begin",` + id + `,"tool":"pen","color":0,"size":0,"pts":[1,1],"w":[1.5]}`,
		"толщина у маркера":    `{"t":"begin",` + id + `,"tool":"marker","color":0,"size":0,"pts":[1,1],"w":[5]}`,
		"append без from":      `{"t":"append",` + id + `,"pts":[1,1]}`,
		"отрицательный from":   `{"t":"append",` + id + `,"from":-1,"pts":[1,1]}`,
		"курсор из двух точек": `{"t":"cursor","at":[1,1,2,2]}`,
		"rename без имени":     `{"t":"rename"}`,
	} {
		t.Run(name, func(t *testing.T) {
			c := e.join(code, hex(100), "")
			c.sendRaw(websocket.MessageText, []byte(msg))
			c.waitClosed(closeBadMessage)
		})
	}
	t.Run("двоичный кадр", func(t *testing.T) {
		c := e.join(code, hex(100), "")
		c.sendRaw(websocket.MessageBinary, []byte(`{"t":"cursor"}`))
		c.waitClosed(closeBadMessage)
	})
	t.Run("дыра в точках", func(t *testing.T) {
		c := e.join(code, hex(100), "")
		c.begin(hex(11), 1, 1)
		c.append(hex(11), 5, 2, 2)
		c.waitClosed(closeBadMessage)
	})
	t.Run("продолжение пера без толщины", func(t *testing.T) {
		c := e.join(code, hex(102), "")
		c.begin(hex(14), 1, 1)
		c.sendRaw(websocket.MessageText, []byte(`{"t":"append","id":"`+hex(14)+`","from":1,"pts":[2,2]}`))
		c.waitClosed(closeBadMessage)
	})
	t.Run("два незаконченных", func(t *testing.T) {
		c := e.join(code, hex(101), "")
		c.begin(hex(12), 1, 1)
		c.begin(hex(13), 1, 1)
		c.waitClosed(closeBadMessage)
	})
}

func TestHello(t *testing.T) {
	t.Parallel()
	lim := testLimits()
	lim.HelloTimeout = time.Second
	e := newEnv(t, lim)
	code := e.newRoom()
	for name, tt := range map[string]struct {
		room, msg string
		want      websocket.StatusCode
	}{
		"другая версия": {code, `{"t":"hello","v":1,"key":"` + hex(1) + `"}`, closeVersion},
		"плохой key":    {code, `{"t":"hello","v":3,"key":"x"}`, closeBadMessage},
		"не hello":      {code, `{"t":"cursor","at":null}`, closeBadMessage},
		"молчание":      {code, ``, closeBadMessage},
		"нет комнаты":   {"abcdefghjkmn", ``, closeNoRoom},
	} {
		t.Run(name, func(t *testing.T) {
			c := &tc{t: t, ws: e.dial(tt.room)}
			if tt.msg != "" {
				c.sendRaw(websocket.MessageText, []byte(tt.msg))
			}
			c.start().waitClosed(tt.want)
		})
	}
}

func TestNamesCursorsAndSecrets(t *testing.T) {
	t.Parallel()
	e := newEnv(t, testLimits())
	code := e.newRoom()
	secret := strings.Repeat("deadbeef", 4)
	watcher := e.connect(code, hex(1), "Смотрю")
	watcher.keepRaw = true
	watcher.start()
	watcher.wait("ready", func() bool { return watcher.ready })
	a := e.join(code, secret, " <b>Аня</b>\u202e\n ")
	a.draw(hex(10), 1, 1)
	a.send(map[string]any{"t": "cursor", "at": []float64{5, 6.5}})
	watcher.wait("курсор", func() bool { return len(watcher.cursors[a.you]) == 2 })
	if got := watcher.users[a.you].Name; got != "<b>Аня</b>" {
		t.Fatalf("имя %q: теги остаются текстом, управляющие символы убираются", got)
	}
	a.send(map[string]any{"t": "rename", "name": strings.Repeat("я", 40)})
	watcher.wait("новое имя", func() bool { return watcher.users[a.you].Name == strings.Repeat("я", 20) })
	a.send(map[string]any{"t": "rename", "name": " \t"})
	watcher.wait("имя гостя", func() bool { return watcher.users[a.you].Name == "Гость 2" })
	a.send(map[string]any{"t": "ping"})
	a.wait("pong", func() bool { return a.pongs == 1 })
	a.send(map[string]any{"t": "cursor", "at": nil})
	watcher.wait("курсор ушёл", func() bool { return watcher.cursors[a.you] == nil })
	if strings.Contains(watcher.raw.String(), secret) {
		t.Fatal("key участника попал к другим")
	}
	if len(a.cursors) != 0 {
		t.Fatal("свой курсор вернулся автору")
	}
}

func TestEmptyRoomIsRemoved(t *testing.T) {
	t.Parallel()
	lim := testLimits()
	lim.EmptyRoom = time.Second
	lim.Rooms = 1
	e := newEnv(t, lim)
	code := e.newRoom()
	a := e.join(code, hex(1), "Аня")
	a.draw(hex(10), 1, 1)
	time.Sleep(2 * lim.EmptyRoom)
	if e.s.room(code) == nil {
		t.Fatal("удалена комната, где есть люди")
	}
	if e.s.createRoom(defaultSheet) != "" {
		t.Fatal("превышен лимит комнат")
	}
	a.ws.CloseNow()
	time.Sleep(lim.EmptyRoom / 5)
	a = e.join(code, hex(1), "Аня") // вернулся вовремя, рисунок на месте
	if len(a.list()) != 1 {
		t.Fatal("штрих пропал")
	}
	time.Sleep(2 * lim.EmptyRoom)
	if e.s.room(code) == nil {
		t.Fatal("вход не остановил отсчёт")
	}
	a.ws.CloseNow()
	for deadline := time.Now().Add(waitLimit); e.s.room(code) != nil; time.Sleep(5 * time.Millisecond) {
		if time.Now().After(deadline) {
			t.Fatal("пустая комната не удалена")
		}
	}
	(&tc{t: t, ws: e.dial(code)}).start().waitClosed(closeNoRoom)
	e.newRoom() // место освободилось
}

func TestHTTP(t *testing.T) {
	t.Parallel()
	lim := testLimits()
	lim.Rooms = 1
	e := newEnv(t, lim)
	do := func(method, path, origin string) (int, string) {
		req, _ := http.NewRequest(method, e.http.URL+path, nil)
		if origin != "" {
			req.Header.Set("Origin", origin)
		}
		res, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer res.Body.Close()
		var b bytes.Buffer
		b.ReadFrom(res.Body)
		return res.StatusCode, strings.TrimSpace(b.String())
	}
	if code, body := do("GET", "/healthz", ""); code != 200 || body != "ok" {
		t.Fatalf("healthz: %d %q", code, body)
	}
	for _, origin := range []string{"", "null", "http://evil.example", e.http.URL + "1"} {
		if code, _ := do("POST", "/api/rooms", origin); code != 403 {
			t.Fatalf("создание с Origin %q: %d", origin, code)
		}
		if code, _ := do("GET", "/ws/abc", origin); code != 403 {
			t.Fatalf("WebSocket с Origin %q: %d", origin, code)
		}
	}
	code, body := do("POST", "/api/rooms", e.http.URL)
	if code != 201 || !regexp.MustCompile(`^\{"code":"[a-hjkmnp-z2-9]{12}"\}$`).MatchString(body) {
		t.Fatalf("создание: %d %s", code, body)
	}
	if code, body := do("POST", "/api/rooms", e.http.URL); code != 503 || body != `{"error":"too_many_rooms"}` {
		t.Fatalf("лимит комнат: %d %s", code, body)
	}
}

func TestShutdown(t *testing.T) {
	t.Parallel()
	e := newEnv(t, testLimits())
	a := e.join(e.newRoom(), hex(1), "Аня")
	ctx, cancel := context.WithTimeout(context.Background(), waitLimit)
	defer cancel()
	if err := e.s.Shutdown(ctx); err != nil {
		t.Fatal(err)
	}
	a.waitClosed(websocket.StatusGoingAway)
	if e.s.createRoom(defaultSheet) != "" {
		t.Fatal("комната создана после остановки")
	}
}

// Два клиента рисуют одновременно. Один дважды теряет связь посреди штриха
// и повторяет неподтверждённое по правилам раздела 8 протокола.
func TestConcurrentDrawingWithReconnect(t *testing.T) {
	t.Parallel()
	e := newEnv(t, testLimits())
	code := e.newRoom()
	a, b := e.join(code, hex(1), "Аня"), e.join(code, hex(2), "Борис")
	const total, size, batch = 60, 50, 5

	// resend отправляет всё, чего нет в списке клиента c.
	resend := func(c *tc, id string, pts []float64) {
		have, done := 0, false
		c.mu.Lock()
		if s := c.strokes[id]; s != nil {
			have, done = len(s.Pts), s.Done
		}
		c.mu.Unlock()
		if done {
			return
		}
		if have == 0 {
			c.begin(id, pts[:batch*2]...)
			have = batch * 2
		}
		for ; have < len(pts); have += batch * 2 {
			c.append(id, have/2, pts[have:min(have+batch*2, len(pts))]...)
		}
		c.op("end", id)
	}

	var wg sync.WaitGroup
	wg.Go(func() {
		for i := range total {
			resend(a, hex(1000+i), line(i, size))
			if i%10 == 9 {
				a.op("undo", hex(1000+i))
			}
			time.Sleep(time.Millisecond)
		}
	})
	next := 0 // первый штрих, который ещё не подтверждён
	for _, cut := range []int{20, 45} {
		for i := next; i < cut; i++ {
			resend(b, hex(2000+i), line(500+i, size))
			time.Sleep(time.Millisecond)
		}
		// Обрыв посреди штриха, без ожидания подтверждений.
		pts := line(500+cut, size)
		b.begin(hex(2000+cut), pts[:20]...)
		b.append(hex(2000+cut), 10, pts[20:40]...)
		b.ws.CloseNow()
		b = e.join(code, hex(2), "Борис")
		for i := next; i <= cut; i++ {
			resend(b, hex(2000+i), line(500+i, size))
		}
		next = cut + 1
	}
	for i := next; i < total; i++ {
		resend(b, hex(2000+i), line(500+i, size))
	}
	b.op("undo", hex(2000+total-1)) // отмена работает и после переподключений
	wg.Wait()

	lastA := hex(1000 + total - 1)
	a.wait("последняя отмена", func() bool { return a.seq > 0 && a.strokes[lastA] == nil && len(a.strokes) == total-6+total-1 })
	late := e.join(code, hex(3), "Поздний")
	e.converge(code, a, b, late)
	if len(b.rejects) != 0 {
		t.Fatalf("отказы: %v", b.rejects)
	}
	byID := map[string][]float64{}
	for _, s := range e.serverStrokes(code) {
		byID[s.ID] = s.Pts
		mustEqual(t, "толщина после обрывов", s.W, widthsOf(s.Pts))
	}
	for i := range total - 1 {
		mustEqual(t, "точки после обрывов", byID[hex(2000+i)], line(500+i, size))
	}
}

// Каждый инструмент доходит до всех со своими полями, в том числе в снимке.
func TestToolsReachEveryone(t *testing.T) {
	t.Parallel()
	e := newEnv(t, testLimits())
	code := e.newRoom()
	a, b := e.join(code, hex(1), "Аня"), e.join(code, hex(2), "Борис")
	for i, tool := range []string{"pen", "marker", "hatch", "eraser"} {
		m := map[string]any{"t": "begin", "id": hex(10 + i), "tool": tool, "color": 0xabcdef, "size": i % 3, "pts": []int{1, 1}}
		switch tool {
		case "pen":
			m["w"] = []int{0}
		case "eraser":
			m["color"] = 0
		}
		a.send(m)
		a.op("end", hex(10+i))
	}
	a.wait("все штрихи", func() bool { return len(a.strokes) == 4 && a.strokes[hex(13)].Done })
	e.converge(code, a, b, e.join(code, hex(3), "Поздний"))
	pen, eraser := b.list()[0], b.list()[3]
	if pen.Color != 0xabcdef || len(pen.W) != 1 || eraser.W != nil {
		t.Fatalf("перо %+v, ластик %+v", pen, eraser)
	}
}
