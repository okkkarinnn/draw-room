package server

import (
	"encoding/json"
	"net"
	"net/http"
)

// LanIP — адрес, с которого компьютер выходит в сеть. Для UDP Dial только
// выбирает маршрут и ничего не отправляет.
func LanIP() string {
	conn, err := net.Dial("udp4", "192.0.2.1:9")
	if err != nil {
		return ""
	}
	defer conn.Close()
	return conn.LocalAddr().(*net.UDPAddr).IP.String()
}

// handleLan сообщает странице, открытой через localhost, адрес компьютера
// в сети: ссылка с localhost на другом устройстве не откроется.
// Отвечает только этому же компьютеру.
func handleLan(w http.ResponseWriter, r *http.Request) {
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	ip := net.ParseIP(host)
	// Запрос от прокси на этом же компьютере тоже приходит с loopback.
	proxied := r.Header.Get("X-Forwarded-For") != "" || r.Header.Get("Forwarded") != ""
	if err != nil || ip == nil || !ip.IsLoopback() || proxied {
		http.NotFound(w, r)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	json.NewEncoder(w).Encode(map[string]string{"ip": LanIP()})
}
