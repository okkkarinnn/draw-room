package server

import (
	"encoding/json"
	"errors"
	"math"
	"strconv"
	"strings"
	"unicode"

	"github.com/coder/websocket"
)

const protocolVersion = 3

// Коды закрытия: docs/protocol.md, раздел 9.
const (
	closeShutdown   = websocket.StatusGoingAway
	closeBadMessage = websocket.StatusCode(4400)
	closeRoomFull   = websocket.StatusCode(4403)
	closeNoRoom     = websocket.StatusCode(4404)
	closeSlow       = websocket.StatusCode(4408)
	closeReplaced   = websocket.StatusCode(4409)
	closeVersion    = websocket.StatusCode(4426)
	closeRate       = websocket.StatusCode(4429)
)

// Причины reject.
const (
	reasonNotYours = "not_yours"
	reasonNotLast  = "not_last"
	reasonNotFound = "not_found"
	reasonIDTaken  = "id_taken"
	reasonStrokes  = "strokes_limit"
	reasonPoints   = "points_limit"
	reasonBubbles  = "bubbles_limit"
	reasonBusy     = "busy"
	reasonChanged  = "changed"
)

// toolPen — единственный инструмент с толщиной в каждой точке.
const toolPen = "pen"

var errBadMessage = errors.New("bad message")

// points — координаты x,y подряд в десятых долях единицы холста.
type points []int16

func (p points) count() int { return len(p) / 2 }

func (p points) MarshalJSON() ([]byte, error) {
	b := make([]byte, 0, len(p)*6+2)
	b = append(b, '[')
	for i, v := range p {
		if i > 0 {
			b = append(b, ',')
		}
		if v < 0 { // бывает только у хвостика бабла
			b = append(b, '-')
			v = -v
		}
		b = strconv.AppendInt(b, int64(v/10), 10)
		if v%10 != 0 {
			b = append(b, '.', byte('0'+v%10))
		}
	}
	return append(b, ']'), nil
}

func tenths(v float64) int16 { return int16(math.Round(v * 10)) }

func parsePoints(raw []float64, max int) (points, error) {
	if len(raw) == 0 || len(raw)%2 != 0 || len(raw)/2 > max {
		return nil, errBadMessage
	}
	out := make(points, len(raw))
	for i, v := range raw {
		limit := float64(canvasWidth)
		if i%2 == 1 {
			limit = canvasHeight
		}
		if !(v >= 0 && v <= limit) {
			return nil, errBadMessage
		}
		out[i] = tenths(v)
	}
	return out, nil
}

// widths — толщина пера в каждой точке, проценты.
type widths []uint8

// MarshalJSON нужен, потому что []uint8 иначе кодируется как base64.
func (w widths) MarshalJSON() ([]byte, error) {
	b := make([]byte, 0, len(w)*3+2)
	b = append(b, '[')
	for i, v := range w {
		if i > 0 {
			b = append(b, ',')
		}
		b = strconv.AppendInt(b, int64(v), 10)
	}
	return append(b, ']'), nil
}

// parseWidths принимает пустой список или по числу на каждую точку.
func parseWidths(raw []int, count int) (widths, error) {
	if len(raw) == 0 {
		return nil, nil
	}
	if len(raw) != count {
		return nil, errBadMessage
	}
	out := make(widths, len(raw))
	for i, v := range raw {
		if v < 0 || v > maxWidth {
			return nil, errBadMessage
		}
		out[i] = uint8(v)
	}
	return out, nil
}

// inbound — любое сообщение клиента после hello, уже проверенное.
// Указатели отличают пропущенное поле от нуля.
type inbound struct {
	T     string    `json:"t"`
	ID    string    `json:"id"`
	Tool  string    `json:"tool"`
	Color *int      `json:"color"`
	Size  *int      `json:"size"`
	From  *int      `json:"from"`
	Pts   []float64 `json:"pts"`
	W     []int     `json:"w"`
	Name  *string   `json:"name"`
	At    []float64 `json:"at"`
	Frame int       `json:"frame"`
	Kind  string    `json:"kind"`
	Box   []float64 `json:"box"`
	Tail  []float64 `json:"tail"`
	Text  *string   `json:"text"`

	// После проверки.
	points    points // Pts или At
	widths    widths // W
	box, tail points
}

func parseInbound(data []byte, lim *Limits) (*inbound, error) {
	m := new(inbound)
	if err := json.Unmarshal(data, m); err != nil {
		return nil, errBadMessage
	}
	var err error
	switch m.T {
	case "begin":
		if !isHexID(m.ID) || !inRange(m.Color, colorCount) || !inRange(m.Size, sizeCount) || !inRange(&m.Frame, maxFrames+1) {
			return nil, errBadMessage
		}
		switch m.Tool {
		case toolPen, "marker", "hatch":
		case "eraser":
			if *m.Color != 0 {
				return nil, errBadMessage
			}
		default:
			return nil, errBadMessage
		}
		if (m.Tool == toolPen) != (len(m.W) > 0) {
			return nil, errBadMessage
		}
		err = m.parseStroke(lim)
	case "append":
		if !isHexID(m.ID) || m.From == nil || *m.From < 0 {
			return nil, errBadMessage
		}
		err = m.parseStroke(lim)
	case "bubble", "place", "lock", "unlock", "text", "remove", "restore":
		err = m.parseBubble()
	case "end", "undo":
		if !isHexID(m.ID) {
			return nil, errBadMessage
		}
	case "ping":
	case "rename":
		if m.Name == nil {
			return nil, errBadMessage
		}
	case "cursor":
		if m.At != nil {
			m.points, err = parsePoints(m.At, 1)
		}
	default:
		return nil, errBadMessage
	}
	return m, err
}

func (m *inbound) parseStroke(lim *Limits) (err error) {
	if m.points, err = parsePoints(m.Pts, lim.PointsPerMessage); err != nil {
		return err
	}
	m.widths, err = parseWidths(m.W, m.points.count())
	return err
}

type hello struct {
	T    string `json:"t"`
	V    int    `json:"v"`
	Key  string `json:"key"`
	Name string `json:"name"`
}

func inRange(v *int, n int) bool { return v != nil && *v >= 0 && *v < n }

// isHexID проверяет id штриха и key участника: 32 символа 0-9a-f.
func isHexID(s string) bool {
	if len(s) != 32 {
		return false
	}
	for i := range len(s) {
		if c := s[i]; (c < '0' || c > '9') && (c < 'a' || c > 'f') {
			return false
		}
	}
	return true
}

// cleanName убирает управляющие символы, включая меняющие направление текста.
func cleanName(name string, user, max int) string {
	name = strings.Map(func(r rune) rune {
		if unicode.IsControl(r) || r == '\u2028' || r == '\u2029' ||
			turnsText(r) {
			return -1
		}
		return r
	}, name)
	name = strings.TrimSpace(name)
	if r := []rune(name); len(r) > max {
		name = strings.TrimSpace(string(r[:max]))
	}
	if name == "" {
		return "Гость " + strconv.Itoa(user)
	}
	return name
}

// Сообщения сервера.

type userInfo struct {
	User int    `json:"user"`
	Name string `json:"name"`
	Hue  int    `json:"hue"`
}

type welcomeMsg struct {
	T     string     `json:"t"`
	V     int        `json:"v"`
	Seq   int        `json:"seq"`
	You   int        `json:"you"`
	Count int        `json:"count"`
	Sheet string     `json:"sheet"`
	Users []userInfo `json:"users"`
}

// strokeView — штрих на момент снимка.
type strokeView struct {
	N     int    `json:"n"`
	ID    string `json:"id"`
	User  int    `json:"user"`
	Tool  string `json:"tool"`
	Color int    `json:"color"`
	Size  int    `json:"size"`
	Frame int    `json:"frame,omitempty"`
	Done  bool   `json:"done"`
	Pts   points `json:"pts"`
	W     widths `json:"w,omitempty"`
}

type beginEvent struct {
	T     string `json:"t"`
	Seq   int    `json:"seq"`
	N     int    `json:"n"`
	User  int    `json:"user"`
	ID    string `json:"id"`
	Tool  string `json:"tool"`
	Color int    `json:"color"`
	Size  int    `json:"size"`
	Frame int    `json:"frame,omitempty"`
	Pts   points `json:"pts"`
	W     widths `json:"w,omitempty"`
}

type appendEvent struct {
	T    string `json:"t"`
	Seq  int    `json:"seq"`
	ID   string `json:"id"`
	From int    `json:"from"`
	Pts  points `json:"pts"`
	W    widths `json:"w,omitempty"`
}

// strokeEvent — end и undo.
type strokeEvent struct {
	T   string `json:"t"`
	Seq int    `json:"seq"`
	ID  string `json:"id"`
}

type joinEvent struct {
	T   string `json:"t"`
	Seq int    `json:"seq"`
	userInfo
}

type leaveEvent struct {
	T    string `json:"t"`
	Seq  int    `json:"seq"`
	User int    `json:"user"`
}

type renameEvent struct {
	T    string `json:"t"`
	Seq  int    `json:"seq"`
	User int    `json:"user"`
	Name string `json:"name"`
}

type cursorMsg struct {
	T    string  `json:"t"`
	User int     `json:"user"`
	At   *points `json:"at"`
}

type tickMsg struct {
	T   string `json:"t"`
	Seq int    `json:"seq"`
}

type rejectMsg struct {
	T      string `json:"t"`
	Op     string `json:"op"`
	ID     string `json:"id"`
	Reason string `json:"reason"`
}

func encode(v any) []byte {
	b, err := json.Marshal(v)
	if err != nil {
		panic(err) // только собственные типы, ошибка возможна лишь в коде
	}
	return b
}

// snapshot — состояние комнаты на момент входа.
type snapshot struct {
	welcome []byte
	strokes []strokeView
	bubbles []byte // nil, если баблов нет
}

// send отдаёт снимок по частям. Следующая часть готовится после отправки предыдущей.
func (s *snapshot) send(partBytes int, write func([]byte) error) error {
	if err := write(s.welcome); err != nil {
		return err
	}
	const head, tail = `{"t":"strokes","list":[`, `]}`
	buf := []byte(head)
	for i := range s.strokes {
		if len(buf) > len(head) {
			buf = append(buf, ',')
		}
		buf = append(buf, encode(&s.strokes[i])...)
		if len(buf) >= partBytes || i == len(s.strokes)-1 {
			if err := write(append(buf, tail...)); err != nil {
				return err
			}
			buf = append(buf[:0], head...)
		}
	}
	if s.bubbles != nil {
		if err := write(s.bubbles); err != nil {
			return err
		}
	}
	return write([]byte(`{"t":"ready"}`))
}
