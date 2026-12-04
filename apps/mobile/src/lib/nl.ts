// Quick-capture parsing: "Ligar contador amanhã 9h" → title "Ligar contador", due tomorrow 09:00 (+ reminder).
import { parseWhen, ymd } from '@talos/core';

export interface ParsedCapture { title: string; due: { date: string; time: string | null; at: Date } | null; phrase: string | null }

const pad = (n: number) => String(n).padStart(2, '0');

export function parseCapture(text: string, ref = new Date()): ParsedCapture {
  const words = text.trim().split(/\s+/).filter(Boolean);
  // Longest trailing phrase that parses as a date, keeping at least one word of title.
  for (let i = 1; i < words.length; i++) {
    const phrase = words.slice(i).join(' ');
    const a = parseWhen(phrase, ref, '09:00');
    if (!a) continue;
    // Explicit time when the result doesn't depend on the default time.
    const b = parseWhen(phrase, ref, '15:37');
    const timed = !!b && a.getTime() === b.getTime();
    const title = words.slice(0, i).join(' ').replace(/\s+(?:em|no|na|para|pra|até|ate|às|as|de)$/i, '');
    return { title: title || text.trim(), due: { date: ymd(a), time: timed ? `${pad(a.getHours())}:${pad(a.getMinutes())}` : null, at: a }, phrase };
  }
  return { title: text.trim(), due: null, phrase: null };
}
