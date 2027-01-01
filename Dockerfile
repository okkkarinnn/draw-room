# Клиент
FROM node:24-alpine AS web
WORKDIR /src/web
COPY web/package.json web/package-lock.json ./
RUN npm ci
COPY web/ ./
# Тест сверяет кадры с таблицей в протоколе
COPY docs/protocol.md /src/docs/
RUN npm test && npm run build

# Сервер со встроенным клиентом
FROM golang:1.25-alpine AS server
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY main.go ./
COPY internal/ internal/
COPY web/embed.go web/
COPY --from=web /src/web/dist web/dist
RUN CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /draw-room .

# В готовом образе только один файл
FROM scratch
COPY --from=server /draw-room /draw-room
USER 65532:65532
ENV PORT=8080
EXPOSE 8080
ENTRYPOINT ["/draw-room"]
