// Числа и типы из docs/protocol.md. Менять вместе с internal/server.

import type { Sheet } from './sheet.ts'

export const VERSION = 3
export const WIDTH = 1600
export const HEIGHT = 1000
export const PAPER = '#FFF3DC'

export const COLORS = [
  { hex: '#14213D', name: 'тушь' },
  { hex: '#FF7A2F', name: 'оранжевый' },
  { hex: '#FFC93C', name: 'жёлтый' },
  { hex: '#1FA6A0', name: 'бирюзовый' },
  { hex: '#D7263D', name: 'красный' },
  { hex: '#2F6FDE', name: 'синий' },
  { hex: '#7B4BB3', name: 'фиолетовый' },
  { hex: '#4C9F38', name: 'зелёный' },
] as const

/** Цвет в сообщениях — число 0xRRGGBB. */
export const rgb = (hex: string): number => parseInt(hex.slice(1), 16)
export const css = (color: number): string => `#${color.toString(16).padStart(6, '0')}`

export type Tool = 'pen' | 'marker' | 'hatch' | 'eraser'
export const WIDTHS: Record<Tool, readonly number[]> = {
  pen: [5, 11, 26],
  marker: [16, 32, 56],
  hatch: [30, 60, 100],
  eraser: [12, 30, 72],
}

export const MAX_STROKES = 5000
export const MAX_ROOM_POINTS = 500_000
export const MAX_STROKE_POINTS = 5000
export const MAX_MESSAGE_POINTS = 500
export const MAX_NAME = 20
export const MAX_BUBBLES = 60
export const MAX_TEXT = 120
export const FLUSH_MS = 33

/** Цвета курсоров по номеру hue. ink — тёмный текст на этом цвете, иначе белый. */
export const HUES = [
  { hex: '#FF7A2F', ink: true },
  { hex: '#1FA6A0', ink: true },
  { hex: '#7B4BB3', ink: false },
  { hex: '#FFC93C', ink: true },
  { hex: '#D7263D', ink: false },
  { hex: '#2F63D0', ink: false },
  { hex: '#7CC45A', ink: true },
  { hex: '#F08BB8', ink: true },
  { hex: '#8A5A2B', ink: false },
  { hex: '#8FA3C7', ink: true },
] as const

export interface StrokeData {
  n: number
  id: string
  user: number
  tool: Tool
  color: number
  size: number
  /** Кадр, которым обрезан штрих; нет или 0 — не обрезан. */
  frame?: number
  done: boolean
  pts: number[]
  /** Толщина пера в каждой точке, 0–100. У других инструментов нет. */
  w?: number[]
}

export type BubbleKind = 'speech' | 'thought' | 'shout'
type Pair = [number, number]

/** Что меняет place. */
export interface Placing {
  /** Центр. */
  at?: Pair
  box?: Pair
  /** Конец хвостика относительно центра. */
  tail?: Pair
}

export interface BubbleData extends Required<Placing> {
  n: number
  id: string
  author: number
  kind: BubbleKind
  text: string
  /** Кто последним менял текст. */
  by?: number
  /** Кто сейчас печатает. */
  lock?: number
  /** Размер выбран вручную. */
  fixed?: boolean
  /** Трогал кто-то кроме автора: отмена такой бабл не убирает. */
  touched?: boolean
}

export interface User {
  user: number
  name: string
  hue: number
}

export type RejectReason =
  | 'not_yours' | 'not_last' | 'not_found' | 'id_taken' | 'strokes_limit' | 'points_limit'
  | 'bubbles_limit' | 'busy' | 'changed'

export interface RejectMsg {
  t: 'reject'
  op: string
  id: string
  reason: RejectReason
}

export interface CursorMsg {
  t: 'cursor'
  user: number
  at: [number, number] | null
}

/** События баблов. user — кто это сделал. */
export type BubbleEvent =
  | ({ t: 'bubble' | 'restore'; seq: number; user: number } & BubbleData)
  | ({ t: 'place'; seq: number; user: number; id: string } & Placing)
  | { t: 'text'; seq: number; user: number; id: string; text: string; box?: Pair }
  | { t: 'lock' | 'remove'; seq: number; user: number; id: string }

/** События с номером seq: только они меняют состояние комнаты. */
export type RoomEvent =
  | BubbleEvent
  | ({ t: 'begin'; seq: number } & Omit<StrokeData, 'done'>)
  | { t: 'append'; seq: number; id: string; from: number; pts: number[]; w?: number[] }
  | { t: 'end' | 'undo'; seq: number; id: string }
  | ({ t: 'join'; seq: number } & User)
  | { t: 'leave'; seq: number; user: number }
  | { t: 'rename'; seq: number; user: number; name: string }

export interface WelcomeMsg {
  t: 'welcome'
  seq: number
  you: number
  count: number
  sheet: Sheet
  users: User[]
}

export type ServerMsg =
  | WelcomeMsg
  | { t: 'strokes'; list: StrokeData[] }
  | { t: 'bubbles'; list: BubbleData[] }
  | { t: 'ready' }
  | { t: 'tick'; seq: number }
  | CursorMsg
  | { t: 'pong' }
  | RejectMsg
  | RoomEvent

export type ClientMsg =
  | { t: 'begin'; id: string; tool: Tool; color: number; size: number; frame?: number; pts: number[]; w?: number[] }
  | { t: 'append'; id: string; from: number; pts: number[]; w?: number[] }
  | { t: 'end' | 'undo' | 'lock' | 'unlock' | 'remove' | 'restore'; id: string }
  | ({ t: 'bubble'; id: string; kind: BubbleKind; text: string } & Required<Placing>)
  | ({ t: 'place'; id: string } & Placing)
  | { t: 'text'; id: string; text: string; box?: Pair }
  | { t: 'rename'; name: string }
  | { t: 'cursor'; at: [number, number] | null }
  | { t: 'ping' }

/** 128 случайных бит. crypto.randomUUID недоступен по HTTP в локальной сети. */
export function randomId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
}
