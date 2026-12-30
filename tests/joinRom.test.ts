import { test } from "node:test";
import * as assert from "node:assert/strict";
import { formatHex } from "../src/core/intelHex";
import { joinRom } from "../src/core/joinRom";

const page = (n: number) => Uint8Array.from({ length: 0x4000 }, (_, i) => (i * 7 + n * 31) & 0xff);
const base = Uint8Array.from({ length: 64 }, (_, i) => 0x80 + i);
const ascii = (s: string) => new TextEncoder().encode(s);
const concat = (...a: Uint8Array[]) => { const out = new Uint8Array(a.reduce((s, x) => s + x.length, 0)); a.reduce((at, x) => (out.set(x, at), at + x.length), 0); return out; };

test("g800 files: base and pages as W wrote them, in any case and mixed with others", () => {
  const files = new Map<string, Uint8Array>([
    ["base.txt", ascii(formatHex([[0, base]]))],
    ["ROM00.TXT", ascii(formatHex([[0x1000, page(0)]]) + "\x1a")],
    ["rom01.bin", page(1)],
    ["rom02.ihx", ascii(formatHex([[0x1000, page(2)]]).split("\r\n").map((l, i) => l && `${10 + i} ${l}`).join("\r\n"))],   // line numbers before ':'
    ["joined.rom", new Uint8Array(3)],
  ]);
  const r = joinRom(files);
  assert.equal(r.pages, 3);
  assert.equal(r.hasBase, true);
  assert.deepEqual(r.rom, concat(base, page(0), page(1), page(2)));
  assert.deepEqual(r.ignored, ["joined.rom"]);
});

test("the binary comes before the Intel HEX of the same page", () => {
  const r = joinRom(new Map([["rom00.bin", page(0)], ["rom00.txt", ascii(formatHex([[0x1000, page(5)]]))]]));
  assert.deepEqual(r.rom, page(0));
  assert.deepEqual(r.ignored, ["rom00.txt"]);
  assert.equal(r.hasBase, false);
});

test("an 8 KB RAM page in four pieces, and bank files", () => {
  const p = page(0);
  const pieces = new Map(["c000", "d000", "e000", "f000"].map((a, i) => [`rom00-${a}.ihx`, ascii(formatHex([[0x0200, p.slice(i * 0x1000, (i + 1) * 0x1000)]]))] as const));
  assert.deepEqual(joinRom(pieces).rom, p);
  pieces.delete("rom00-e000.ihx");
  assert.throws(() => joinRom(pieces), /rom00-e000 /);
  assert.deepEqual(joinRom(new Map([["bank0.bin", page(0)], ["bank1.bin", page(1)], ["base.bin", concat(base, new Uint8Array(100))]])).rom, concat(base, page(0), page(1)));
});

test("what cannot be joined", () => {
  assert.throws(() => joinRom(new Map([["rom01.bin", page(1)]])), /rom00/);
  assert.throws(() => joinRom(new Map([["rom00.bin", page(0)], ["rom02.bin", page(2)]])), /rom01.*rom02/s);
  assert.throws(() => joinRom(new Map([["rom00.bin", page(0).slice(1)]])), /16383/);
  assert.throws(() => joinRom(new Map([["rom00.bin", page(0)], ["base.bin", base.slice(0, 32)]])), /base\.bin.*32/);
  const cut = formatHex([[0x1000, page(0)]]).split("\r\n");
  cut.splice(100, 1);   // a line lost on the way
  assert.throws(() => joinRom(new Map([["rom00.txt", ascii(cut.join("\r\n"))]])), /16 バイトがありません|16 of the/);
  assert.throws(() => joinRom(new Map([["rom00.txt", ascii(":10100000FF\r\n")]])), /rom00\.txt/);
});
