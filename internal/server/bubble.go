package server

import (
	"slices"
	"strings"
	"time"
	"unicode"
)

// sheets — листы и число кадров на каждом: docs/protocol.md, раздел 3.
var sheets = map[string]int{"clean": 0, "three": 3, "four": 4, "manga": 5}

const (
	defaultSheet = "clean"
	maxFrames    = 5
	minBubble    = 40 // наименьшая сторона бабла
)

// bubbleView — бабл, каким его видят клиенты.
type bubbleView struct {
	N       int    `json:"n"`
	ID      string `json:"id"`
	Author  int    `json:"author"`
	Kind    string `json:"kind"`
	At      points `json:"at"`
	Box     points `json:"box"`
	Tail    points `json:"tail"`
	Text    string `json:"text"`
	By      int    `json:"by,omitempty"`
	Lock    int    `json:"lock,omitempty"`
	Fixed   bool   `json:"fixed,omitempty"`
	Touched bool   `json:"touched,omitempty"`
}

type bubble struct {
	bubbleView
	author *participant
	holder *participant // кто правит текст
}

// touch отмечает, что бабл изменил p.
func (b *bubble) touch(p *participant) {
	if b.author != p {
		b.Touched = true
	}
}

// bubbleEvent — bubble и restore: полное состояние.
type bubbleEvent struct {
	T    string `json:"t"`
	Seq  int    `json:"seq"`
	User int    `json:"user"`
	bubbleView
}

type placeEvent struct {
	T    string `json:"t"`
	Seq  int    `json:"seq"`
	User int    `json:"user"`
	ID   string `json:"id"`
	At   points `json:"at,omitempty"`
	Box  points `json:"box,omitempty"`
	Tail points `json:"tail,omitempty"`
}

type textEvent struct {
	T    string `json:"t"`
	Seq  int    `json:"seq"`
	User int    `json:"user"`
	ID   string `json:"id"`
	Text string `json:"text"`
	Box  points `json:"box,omitempty"`
}

// bubbleMark — lock и remove.
type bubbleMark struct {
	T    string `json:"t"`
	Seq  int    `json:"seq"`
	User int    `json:"user"`
	ID   string `json:"id"`
}

type bubblesMsg struct {
	T    string       `json:"t"`
	List []bubbleView `json:"list"`
}

// parseBubble проверяет сообщения о баблах.
func (m *inbound) parseBubble() error {
	if !isHexID(m.ID) {
		return errBadMessage
	}
	pair := func(raw []float64, x0, y0, x1, y1 float64) (points, error) {
		if raw == nil {
			return nil, nil
		}
		if len(raw) != 2 || !(raw[0] >= x0 && raw[0] <= x1 && raw[1] >= y0 && raw[1] <= y1) {
			return nil, errBadMessage
		}
		return points{tenths(raw[0]), tenths(raw[1])}, nil
	}
	var err1, err2, err3 error
	m.points, err1 = pair(m.At, 0, 0, canvasWidth, canvasHeight)
	m.box, err2 = pair(m.Box, minBubble, minBubble, canvasWidth, canvasHeight)
	m.tail, err3 = pair(m.Tail, -canvasWidth, -canvasHeight, canvasWidth, canvasHeight)
	if err1 != nil || err2 != nil || err3 != nil {
		return errBadMessage
	}
	bad := false
	switch m.T {
	case "bubble":
		known := m.Kind == "speech" || m.Kind == "thought" || m.Kind == "shout"
		bad = !known || m.Text == nil || m.points == nil || m.box == nil || m.tail == nil
	case "place":
		bad = m.points == nil && m.box == nil && m.tail == nil
	case "text":
		bad = m.Text == nil
	}
	if bad {
		return errBadMessage
	}
	return nil
}

// turnsText сообщает о символах, меняющих направление текста.
func turnsText(r rune) bool {
	return (r >= '\u202a' && r <= '\u202e') || (r >= '\u2066' && r <= '\u2069') ||
		r == '\u200e' || r == '\u200f' || r == '\u061c'
}

// cleanText оставляет от текста одну строку из видимых символов.
func cleanText(text string, max int) string {
	text = strings.Map(func(r rune) rune {
		switch {
		case turnsText(r):
			return -1
		case unicode.IsControl(r) || r == '\u2028' || r == '\u2029':
			return ' '
		}
		return r
	}, text)
	if r := []rune(text); len(r) > max {
		text = string(r[:max])
	}
	return text
}

func (r *room) findBubble(id string) *bubble {
	for _, b := range r.bubbles {
		if b.ID == id {
			return b
		}
	}
	return nil
}

// addBubble ставит бабл на место по n.
func (r *room) addBubble(b *bubble) {
	i, _ := slices.BinarySearchFunc(r.bubbles, b.N, func(o *bubble, n int) int { return o.N - n })
	r.bubbles = slices.Insert(r.bubbles, i, b)
}

// dropBubble убирает бабл вместе с правом на его правку.
func (r *room) dropBubble(b *bubble) {
	r.bubbles = slices.DeleteFunc(r.bubbles, func(o *bubble) bool { return o == b })
	if b.holder != nil {
		b.holder.stopTyping()
		b.holder, b.Lock = nil, 0
	}
}

func (r *room) handleBubble(p *participant, m *inbound) {
	if m.T == "bubble" {
		r.createBubble(p, m)
		return
	}
	if m.T == "restore" {
		r.restoreBubble(p, m)
		return
	}
	b := r.findBubble(m.ID)
	if b == nil {
		if m.T != "unlock" {
			r.reject(p, m, reasonNotFound)
		}
		return
	}
	switch m.T {
	case "place":
		if m.points != nil {
			b.At = m.points
		}
		if m.box != nil {
			b.Box, b.Fixed = m.box, true
		}
		if m.tail != nil {
			b.Tail = m.tail
		}
		b.touch(p)
		r.broadcast(placeEvent{"place", r.nextSeq(), p.User, b.ID, m.points, m.box, m.tail}, nil, false)
	case "lock":
		if b.holder != nil && b.holder != p {
			r.reject(p, m, reasonBusy)
			return
		}
		if b.holder == p {
			r.keepTyping(p)
			return
		}
		r.unlock(p)
		if p.conn == nil { // не успевал принимать и отключён рассылкой
			return
		}
		b.holder, b.Lock, p.typing = p, p.User, b
		b.touch(p)
		r.keepTyping(p)
		r.broadcast(bubbleMark{"lock", r.nextSeq(), p.User, b.ID}, nil, false)
	case "unlock":
		if b.holder == p {
			r.unlock(p)
		}
	case "text":
		if b.holder != p {
			r.reject(p, m, reasonBusy)
			return
		}
		b.Text, b.By = cleanText(*m.Text, r.lim.BubbleText), p.User
		if m.box != nil {
			b.Box = m.box
		}
		b.touch(p)
		r.keepTyping(p)
		r.broadcast(textEvent{"text", r.nextSeq(), p.User, b.ID, b.Text, m.box}, nil, false)
	case "remove":
		if b.holder != nil && b.holder != p {
			r.reject(p, m, reasonBusy)
			return
		}
		r.dropBubble(b)
		b.touch(p)
		p.removed = b
		if b.author != p {
			r.forget(b.author)
		}
		r.broadcast(bubbleMark{"remove", r.nextSeq(), p.User, b.ID}, nil, false)
	}
}

func (r *room) createBubble(p *participant, m *inbound) {
	if r.byID[m.ID] != nil || r.findBubble(m.ID) != nil {
		r.reject(p, m, reasonIDTaken)
		return
	}
	if len(r.bubbles) >= r.lim.BubblesPerRoom {
		r.reject(p, m, reasonBubbles)
		return
	}
	r.lastN++
	b := &bubble{author: p, bubbleView: bubbleView{
		N: r.lastN, ID: m.ID, Author: p.User, Kind: m.Kind, At: m.points, Box: m.box, Tail: m.tail,
		Text: cleanText(*m.Text, r.lim.BubbleText), By: p.User,
	}}
	r.addBubble(b)
	r.broadcast(bubbleEvent{"bubble", r.nextSeq(), p.User, b.bubbleView}, nil, false)
}

func (r *room) restoreBubble(p *participant, m *inbound) {
	b := p.removed
	if b == nil || b.ID != m.ID {
		r.reject(p, m, reasonNotFound)
		return
	}
	if r.byID[m.ID] != nil || r.findBubble(m.ID) != nil {
		r.reject(p, m, reasonIDTaken) // тем же id уже поставили другой
		return
	}
	if len(r.bubbles) >= r.lim.BubblesPerRoom {
		r.reject(p, m, reasonBubbles)
		return
	}
	p.removed = nil
	// Автор мог уйти, и комната его забыла. Личность та же, пока жив key.
	if known := r.people[b.author.key]; known == nil {
		r.people[b.author.key] = b.author
	} else if known != b.author {
		b.Touched = true // вернулся под новым номером: бабл уже не его
	}
	r.addBubble(b)
	r.broadcast(bubbleEvent{"restore", r.nextSeq(), p.User, b.bubbleView}, nil, false)
}

// keepTyping отсчитывает время без ввода заново.
func (r *room) keepTyping(p *participant) {
	if p.typingTimer != nil {
		p.typingTimer.Stop()
	}
	var t *time.Timer
	t = time.AfterFunc(r.lim.TypingIdle, func() {
		r.do(func() {
			if p.typingTimer == t {
				r.unlock(p)
			}
		})
	})
	p.typingTimer = t
}

// stopTyping забывает о правке, ничего не рассылая.
func (p *participant) stopTyping() {
	if p.typingTimer != nil {
		p.typingTimer.Stop()
	}
	p.typing, p.typingTimer = nil, nil
}

// unlock отдаёт право на правку, если оно есть.
func (r *room) unlock(p *participant) {
	b := p.typing
	if b == nil {
		return
	}
	p.stopTyping()
	b.holder, b.Lock = nil, 0
	r.broadcast(bubbleMark{"lock", r.nextSeq(), 0, b.ID}, nil, false)
}

// forget убирает участника, которого нет в сети и от которого ничего не осталось.
func (r *room) forget(p *participant) {
	if p.conn == nil && len(p.strokes) == 0 && p.removed == nil && r.lastBubble(p, true) == nil && r.people[p.key] == p {
		delete(r.people, p.key)
	}
}

// lastBubble — последний бабл участника; без touched — только нетронутый другими.
func (r *room) lastBubble(p *participant, touched bool) *bubble {
	for _, b := range slices.Backward(r.bubbles) {
		if b.author == p && (touched || !b.Touched) {
			return b
		}
	}
	return nil
}

func (r *room) newerBubble(p *participant, n int) bool {
	b := r.lastBubble(p, false)
	return b != nil && b.N > n
}

func (r *room) undoBubble(p *participant, m *inbound, b *bubble) {
	switch {
	case b.author != p:
		r.reject(p, m, reasonNotYours)
	case b.Touched:
		r.reject(p, m, reasonChanged)
	case r.lastBubble(p, false) != b || (len(p.strokes) > 0 && p.strokes[len(p.strokes)-1].N > b.N):
		r.reject(p, m, reasonNotLast)
	default:
		r.dropBubble(b)
		r.broadcast(strokeEvent{"undo", r.nextSeq(), b.ID}, nil, false)
	}
}
