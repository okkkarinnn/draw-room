package server

import "time"

// Размеры холста и наборов инструментов. Менять только вместе с клиентом
// и docs/protocol.md.
const (
	canvasWidth  = 1600
	canvasHeight = 1000
	colorCount   = 1 << 24 // 0xRRGGBB
	sizeCount    = 3
	maxWidth     = 100 // проценты толщины пера
)

// Limits — все настраиваемые числа сервера. Описание: docs/protocol.md, раздел 10.
type Limits struct {
	Rooms            int // комнат на сервере
	UsersPerRoom     int // людей в комнате одновременно, не больше 10 цветов курсора
	StrokesPerRoom   int
	PointsPerRoom    int
	PointsPerStroke  int
	PointsPerMessage int
	NameLength       int // символов Unicode
	BubblesPerRoom   int
	BubbleText       int // символов Unicode

	MessageBytes  int64   // размер сообщения клиента
	MessageRate   float64 // сообщений в секунду
	MessageBurst  float64 // запас сверх частоты
	SnapshotBytes int     // после этого размера часть снимка закрывается

	SendQueue        int // очередь на отправку, сообщений
	LoadingSendQueue int // она же, пока клиент загружает комнату
	SendQueueBytes   int

	HelloTimeout    time.Duration
	WriteTimeout    time.Duration // запись одного сообщения
	LoadingTimeout  time.Duration // загрузка комнаты и догон
	CloseGrace      time.Duration // сколько ждать зависшую запись при закрытии
	PingInterval    time.Duration
	PingTimeout     time.Duration
	TickInterval    time.Duration
	AbandonedStroke time.Duration // ожидание автора незаконченного штриха
	TypingIdle      time.Duration // правка бабла без ввода
	EmptyRoom       time.Duration // жизнь пустой комнаты

	HeaderTimeout   time.Duration // чтение заголовков HTTP
	IdleTimeout     time.Duration // простаивающее соединение HTTP
	ShutdownTimeout time.Duration
}

// DefaultLimits возвращает рабочие значения.
func DefaultLimits() Limits {
	return Limits{
		Rooms:            100,
		UsersPerRoom:     10,
		StrokesPerRoom:   5000,
		PointsPerRoom:    500_000,
		PointsPerStroke:  5000,
		PointsPerMessage: 500,
		NameLength:       20,
		BubblesPerRoom:   60,
		BubbleText:       120,

		MessageBytes:  16 << 10,
		MessageRate:   60,
		MessageBurst:  120,
		SnapshotBytes: 64 << 10,

		SendQueue:        2048,
		LoadingSendQueue: 20_000,
		SendQueueBytes:   8 << 20,

		HelloTimeout:    5 * time.Second,
		WriteTimeout:    10 * time.Second,
		LoadingTimeout:  75 * time.Second,
		CloseGrace:      time.Second,
		PingInterval:    20 * time.Second,
		PingTimeout:     10 * time.Second,
		TickInterval:    10 * time.Second,
		AbandonedStroke: 60 * time.Second,
		TypingIdle:      30 * time.Second,
		EmptyRoom:       10 * time.Minute,

		HeaderTimeout:   5 * time.Second,
		IdleTimeout:     60 * time.Second,
		ShutdownTimeout: 10 * time.Second,
	}
}
