package server

import (
	"bytes"
	"math/rand/v2"
	"net/http"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/coder/websocket"
)

// Поздний вошедший видит лист, кадр штриха и баблы так же, как все.
func TestSheetAndBubblesInSnapshot(t *testing.T) {
	t.Parallel()
	e := newEnv(t, testLimits())
	code := e.newSheet("manga")
	a := e.join(code, hex(1), "Аня")
	a.send(map[string]any{"t": "begin", "id": hex(10), "tool": "marker", "color": 1, "size": 0, "frame": 5, "pts": []float64{1200, 500}})
	a.op("end", hex(10))
	a.bubble(hex(11), "Ә Ғ Қ Ң Ө Ұ Ү Һ І")
	a.send(map[string]any{"t": "place", "id": hex(11), "at": []float64{500.24, 0}, "box": []float64{300, 200}, "tail": []float64{-0.3, -1000}})
	a.op("lock", hex(11))
	a.wait("право", func() bool { return a.bubbles[hex(11)].Lock == a.you })
	b := e.join(code, hex(2), "Боря")
	e.converge(code, a, b)
	if b.sheet != "manga" || b.list()[0].Frame != 5 {
		t.Fatalf("лист %q, штрихи %v", b.sheet, b.list())
	}
	mustEqual(t, "бабл", b.bubbleList(), []mBubble{{
		N: 2, ID: hex(11), Author: 1, Kind: "speech", At: []float64{500.2, 0}, Box: []float64{300, 200}, Tail: []float64{-0.3, -1000},
		Text: "Ә Ғ Қ Ң Ө Ұ Ү Һ І", By: 1, Lock: 1, Fixed: true,
	}})
}

func TestFrameMustExist(t *testing.T) {
	t.Parallel()
	e := newEnv(t, testLimits())
	for sheet, frames := range sheets {
		code := e.newSheet(sheet)
		c := e.join(code, hex(1), "")
		for f := range frames + 1 {
			c.send(map[string]any{"t": "begin", "id": hex(10 + f), "tool": "hatch", "color": 1, "size": 0, "frame": f, "pts": []float64{1, 1}})
			c.op("end", hex(10+f))
		}
		c.wait("все кадры", func() bool { return len(c.strokes) == frames+1 })
		c.send(map[string]any{"t": "begin", "id": hex(30), "tool": "hatch", "color": 1, "size": 0, "frame": frames + 1, "pts": []float64{1, 1}})
		c.waitClosed(closeBadMessage)
	}
}

func TestCreateWithSheet(t *testing.T) {
	t.Parallel()
	e := newEnv(t, testLimits())
	for body, want := range map[string]int{
		"": 201, `{}`: 201, `{"sheet":"clean"}`: 201, `{"sheet":"three"}`: 201, `{"sheet":"four"}`: 201, `{"sheet":"manga"}`: 201,
		`{"sheet":"five"}`: 400, `{"sheet":""}`: 400, `{"sheet":1}`: 400, `{`: 400, strings.Repeat(" ", createBytes) + `{}`: 400,
	} {
		req, _ := http.NewRequest("POST", e.http.URL+"/api/rooms", bytes.NewReader([]byte(body)))
		req.Header.Set("Origin", e.http.URL)
		res, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		res.Body.Close()
		if res.StatusCode != want {
			t.Errorf("тело %.20q: %d, нужен %d", body, res.StatusCode, want)
		}
	}
}

// Двигают двое сразу: у всех остаётся последнее по порядку сервера.
func TestLastPlaceWins(t *testing.T) {
	t.Parallel()
	e := newEnv(t, testLimits())
	code := e.newRoom()
	a, b := e.join(code, hex(1), ""), e.join(code, hex(2), "")
	a.bubble(hex(10), "")
	b.wait("бабл", func() bool { return len(b.bubbles) == 1 })
	var wg sync.WaitGroup
	for i, c := range []*tc{a, b} {
		wg.Go(func() {
			for k := range 100 {
				c.send(map[string]any{"t": "place", "id": hex(10), "at": []float64{float64(k), float64(i)}})
			}
		})
	}
	wg.Wait()
	a.wait("все перемещения", func() bool { return a.seq == 203 })
	e.converge(code, a, b, e.join(code, hex(3), ""))
}

func TestOnlyOneTypes(t *testing.T) {
	t.Parallel()
	e := newEnv(t, testLimits())
	code := e.newRoom()
	a, b := e.join(code, hex(1), ""), e.join(code, hex(2), "")
	id := hex(10)
	a.bubble(id, "")
	b.wait("бабл", func() bool { return b.bubbles[id] != nil })
	free := func() bool { return a.bubbles[id].Lock == 0 }

	a.text(id, "без права")
	a.waitReject("text:busy")
	a.op("lock", id)
	b.wait("чужое право", func() bool { return b.bubbles[id].Lock == a.you })
	b.op("lock", id)
	b.waitReject("lock:busy")
	b.text(id, "чужой")
	b.waitReject("text:busy")
	b.op("remove", id)
	b.waitReject("remove:busy")
	b.op("unlock", id) // чужое право так не снять
	b.send(map[string]any{"t": "place", "id": id, "at": []float64{1, 1}})
	b.wait("перемещение", func() bool { return b.bubbles[id].At[0] == 1 && b.bubbles[id].Lock == a.you })
	a.text(id, "Сәл")
	a.op("unlock", id)
	a.wait("право свободно", func() bool { return a.bubbles[id].Text == "Сәл" && a.bubbles[id].Lock == 0 })

	// Обрыв снимает право, набранное остаётся.
	b.op("lock", id)
	b.text(id, "Сәлем")
	a.wait("текст", func() bool { return a.bubbles[id].Text == "Сәлем" })
	b.ws.CloseNow()
	a.wait("право после обрыва", free)
	// Вторая вкладка с тем же key тоже начинает без права.
	b = e.join(code, hex(2), "")
	b.op("lock", id)
	b.wait("право", func() bool { return b.bubbles[id].Lock == b.you })
	b2 := e.join(code, hex(2), "")
	a.wait("право после вытеснения", free)
	// Новое право освобождает прежнее.
	a.bubble(hex(11), "")
	a.op("lock", id)
	a.op("lock", hex(11))
	a.wait("второе право", func() bool { return free() && a.bubbles[hex(11)].Lock == a.you })
	e.converge(code, a, b2)
}

func TestTypingTimesOut(t *testing.T) {
	t.Parallel()
	lim := testLimits()
	lim.TypingIdle = 300 * time.Millisecond
	e := newEnv(t, lim)
	code := e.newRoom()
	a := e.join(code, hex(1), "")
	id := hex(10)
	a.bubble(id, "")
	a.op("lock", id)
	start := time.Now()
	for range 8 { // ввод продлевает право
		a.text(id, "печатаю")
		time.Sleep(60 * time.Millisecond)
	}
	a.mu.Lock()
	held := a.bubbles[id].Lock
	a.mu.Unlock()
	if spent := time.Since(start); spent < 700*time.Millisecond && held != a.you {
		t.Fatal("право снято, хотя человек печатал")
	}
	a.wait("право снято", func() bool { return a.bubbles[id].Lock == 0 })
	if a.bubbles[id].Text != "печатаю" {
		t.Fatal("набранное пропало")
	}
	e.converge(code, a)
}

func TestUndoBubbles(t *testing.T) {
	t.Parallel()
	e := newEnv(t, testLimits())
	code := e.newRoom()
	a, b := e.join(code, hex(1), ""), e.join(code, hex(2), "")
	a.draw(hex(10), 1, 1)
	a.bubble(hex(11), "мой")
	a.op("undo", hex(10))
	a.waitReject("undo:not_last")
	b.op("undo", hex(11))
	b.waitReject("undo:not_yours")
	// Своё перемещение и текст отмене не мешают.
	a.send(map[string]any{"t": "place", "id": hex(11), "at": []float64{5, 5}})
	a.op("lock", hex(11))
	a.text(hex(11), "мой текст")
	a.op("undo", hex(11))
	a.wait("отмена бабла", func() bool { return len(a.bubbles) == 0 })
	// После чужого действия отменяется то, что было до бабла.
	for i, touch := range []map[string]any{{"t": "place", "tail": []float64{1, 1}}, {"t": "lock"}} {
		id := hex(20 + i)
		a.bubble(id, "")
		b.wait("бабл", func() bool { return b.bubbles[id] != nil })
		touch["id"] = id
		b.send(touch)
		a.wait("чужое действие", func() bool { return a.bubbles[id].Touched })
		a.op("undo", id)
		a.waitReject("undo:changed")
	}
	a.bubble(hex(30), "")
	a.draw(hex(31), 2, 2)
	a.op("undo", hex(30))
	a.waitReject("undo:not_last")
	for _, id := range []string{hex(31), hex(30), hex(10)} {
		a.op("undo", id)
	}
	a.wait("всё своё отменено", func() bool { return len(a.strokes) == 0 && len(a.bubbles) == 2 })
	e.converge(code, a, b, e.join(code, hex(3), ""))
}

func TestRemoveAndRestore(t *testing.T) {
	t.Parallel()
	e := newEnv(t, testLimits())
	code := e.newRoom()
	a, b := e.join(code, hex(1), ""), e.join(code, hex(2), "")
	a.bubble(hex(10), "первый")
	a.bubble(hex(11), "второй")
	b.wait("баблы", func() bool { return len(b.bubbles) == 2 })
	before := b.bubbleList()[0]
	b.op("remove", hex(10))
	a.wait("удаление", func() bool { return len(a.bubbles) == 1 })
	a.op("restore", hex(10)) // удалял не он
	a.waitReject("restore:not_found")
	a.send(map[string]any{"t": "place", "id": hex(10), "at": []float64{1, 1}})
	a.waitReject("place:not_found")
	b.op("restore", hex(10))
	a.wait("возврат", func() bool { return len(a.bubbles) == 2 })
	before.Touched = true
	mustEqual(t, "вернулся целиком и на своё место", a.bubbleList()[0], before)
	b.op("restore", hex(10))
	b.waitReject("restore:not_found")

	// Право на правку вместе с баблом исчезает.
	a.op("lock", hex(11))
	a.op("remove", hex(11))
	a.op("restore", hex(11))
	a.op("lock", hex(10))
	a.wait("возврат своего", func() bool {
		return a.bubbles[hex(11)] != nil && a.bubbles[hex(11)].Lock == 0 && a.bubbles[hex(10)].Lock == a.you
	})
	e.converge(code, a, b)
}

func TestBubblesLimit(t *testing.T) {
	t.Parallel()
	e := newEnv(t, testLimits())
	code := e.newRoom()
	a := e.join(code, hex(1), "")
	for i := range 60 {
		a.bubble(hex(100+i), strings.Repeat("ұ", 120))
	}
	more := map[string]any{"t": "bubble", "id": hex(1), "kind": "shout", "at": []int{1, 1}, "box": []int{50, 50}, "tail": []int{0, 0}, "text": ""}
	a.send(more)
	a.waitReject("bubble:bubbles_limit")
	a.op("remove", hex(100))
	a.send(more)
	a.wait("место освободилось", func() bool { return a.bubbles[hex(1)] != nil })
	a.op("restore", hex(100))
	a.waitReject("restore:bubbles_limit")
	more["id"] = hex(1)
	a.send(more)
	a.waitReject("bubble:id_taken")
	e.converge(code, a, e.join(code, hex(2), ""))
}

func TestCleanText(t *testing.T) {
	t.Parallel()
	for in, want := range map[string]string{
		"Сәлем, қалың қалай?":    "Сәлем, қалың қалай?",
		" пробелы по краям ":     " пробелы по краям ",
		"две\nстроки\tи\x00всё":  "две строки и всё",
		"а\u202eб\u2066в\u200fг": "абвг",
		"<b>не HTML</b>":         "<b>не HTML</b>",
		strings.Repeat("ғ", 130): strings.Repeat("ғ", 120),
		strings.Repeat("🙂", 121): strings.Repeat("🙂", 120),
		"а\u2028б":               "а б",
	} {
		if got := cleanText(in, 120); got != want {
			t.Errorf("%q: получили %q, нужно %q", in, got, want)
		}
	}
}

func TestInvalidBubbles(t *testing.T) {
	t.Parallel()
	e := newEnv(t, testLimits())
	code := e.newRoom()
	id := `"id":"` + hex(10) + `"`
	ok := `{"t":"bubble",` + id + `,"kind":"speech","at":[1,1],"box":[50,50],"tail":[0,0],"text":""}`
	for name, msg := range map[string]string{
		"короткий id":        strings.Replace(ok, hex(10), "ab", 1),
		"чужой вид":          strings.Replace(ok, "speech", "whisper", 1),
		"без текста":         strings.Replace(ok, `,"text":""`, "", 1),
		"текст не строка":    strings.Replace(ok, `"text":""`, `"text":5`, 1),
		"без места":          strings.Replace(ok, `"at":[1,1],`, "", 1),
		"место за краем":     strings.Replace(ok, "[1,1]", "[1,1000.1]", 1),
		"три числа":          strings.Replace(ok, "[1,1]", "[1,1,1]", 1),
		"слишком мал":        strings.Replace(ok, "[50,50]", "[39,50]", 1),
		"слишком велик":      strings.Replace(ok, "[50,50]", "[50,1001]", 1),
		"хвостик далеко":     strings.Replace(ok, "[0,0]", "[-1601,0]", 1),
		"пустой place":       `{"t":"place",` + id + `}`,
		"place за край":      `{"t":"place",` + id + `,"at":[-1,0]}`,
		"text без текста":    `{"t":"text",` + id + `}`,
		"отрицательный кадр": `{"t":"begin",` + id + `,"tool":"marker","color":0,"size":0,"frame":-1,"pts":[1,1]}`,
	} {
		t.Run(name, func(t *testing.T) {
			c := e.join(code, hex(100), "")
			c.sendRaw(websocket.MessageText, []byte(msg))
			c.waitClosed(closeBadMessage)
		})
	}
	if n := len(e.serverBubbles(code)); n != 0 {
		t.Fatalf("после плохих сообщений баблов %d", n)
	}
}

// Случайные действия троих с обрывами: у всех одно и то же.
func TestConcurrentBubbles(t *testing.T) {
	t.Parallel()
	lim := testLimits()
	lim.TypingIdle = 20 * time.Millisecond
	e := newEnv(t, lim)
	code := e.newSheet("four")
	const people, steps = 3, 400
	clients := make([]*tc, people)
	for i := range clients {
		clients[i] = e.join(code, hex(1+i), "")
	}
	var wg sync.WaitGroup
	for i := range clients {
		wg.Go(func() {
			rnd := rand.New(rand.NewPCG(uint64(i), 7))
			c := clients[i]
			for k := range steps {
				id := hex(100 + rnd.IntN(8))
				switch rnd.IntN(9) {
				case 0, 1:
					c.send(map[string]any{"t": "bubble", "id": id, "kind": "thought", "at": []int{1, 1}, "box": []int{50, 50}, "tail": []int{0, 0}, "text": ""})
				case 2, 3:
					c.send(map[string]any{"t": "place", "id": id, "at": []int{k, i}})
				case 4:
					c.op("lock", id)
				case 5:
					c.text(id, "текст")
				case 6:
					c.op([]string{"unlock", "undo"}[k%2], id)
				case 7:
					c.op([]string{"remove", "restore"}[k%2], id)
				case 8:
					if k%5 == 0 {
						c.ws.CloseNow()
						c = e.join(code, hex(1+i), "")
					}
				}
			}
			clients[i] = c
		})
	}
	wg.Wait()
	time.Sleep(60 * time.Millisecond) // права по времени уже сняты
	e.converge(code, append(clients, e.join(code, hex(9), ""))...)
	for _, b := range e.serverBubbles(code) {
		if b.Lock != 0 {
			t.Errorf("право не снято: %+v", b)
		}
	}
}
