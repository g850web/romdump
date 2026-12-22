// Port of the checks in pc-g850_tools/RomDump/tests/G850RomDump.Tests/Program.cs that do not use a folder.
import { test } from "node:test";
import * as assert from "node:assert/strict";
import { assembleAuto, assembleManual, autoSource, binaryOf, makeTag, MAX_AUTO_PAGES, ORIGIN } from "../src/core/helper";
import { formatHex, HexReceiver, HexTransfer, parseRecord, readTransfers } from "../src/core/intelHex";
import { AUTO_USER_COMMAND, BASE_SIZE, MODELS, PAGE_SIZE, PocketModel } from "../src/core/model";
import { BASE, DumpSession, Unit } from "../src/core/session";

let seed = 850;
const random = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed; };
const bytes = (n: number) => Uint8Array.from({ length: n }, () => random() & 0xff);
const model = (id: string) => MODELS.find(m => m.id === id)!;
const indexOf = (hay: Uint8Array, needle: number[]) => hay.findIndex((_, i) => needle.every((b, k) => hay[i + k] === b));

function wOutput(m: PocketModel, page: number, chunk: number, rom: Uint8Array): string {
  const at = page * PAGE_SIZE + chunk * m.chunkSize;
  const data = new Uint8Array(4 + m.chunkSize);
  data.set(makeTag(page, 0xC0 + (chunk * m.chunkSize >> 8)));
  data.set(rom.slice(at, at + m.chunkSize), 4);
  return formatHex([[m.tag, data]]) + "\x1a";
}
function receive(text: string): HexTransfer[] {
  const done: HexTransfer[] = [];
  const r = new HexReceiver();
  r.onCompleted = t => done.push(t);
  for (let i = 0; i < text.length;) { const n = Math.min(1 + random() % 300, text.length - i); r.feed(text.slice(i, i + n)); i += n; }
  return done;
}
const eq = (a?: Unit, b?: Unit) => a?.page === b?.page && a?.chunk === b?.chunk;

test("intel hex", () => {
  assert.equal(formatHex([[0x0100, Uint8Array.of(6, 10)]]), ":02010000060AED\r\n:00000001FF\r\n");
  const r = parseRecord(" :02010000060aed ").record!;
  assert.ok(r.address === 0x100 && r.data.join() === "6,10");
  assert.ok(parseRecord(":02010000060AEC").error);
  assert.ok(parseRecord(":0201000006").error);
});

test("helpers fit", () => {
  for (const m of MODELS) {
    const asm = assembleManual(m);
    assert.ok(ORIGIN + binaryOf(asm).length <= m.tag, m.id);
    assert.equal(m.dumpCommand, m.smallRam ? "W01FC,11FF" : "W0FFC,4FFF");
    const longest = assembleAuto(m, [...Array(MAX_AUTO_PAGES).keys()].map(i => i % m.maxPages));
    assert.ok(ORIGIN + binaryOf(longest).length <= parseInt(AUTO_USER_COMMAND.slice(4), 16) + 1, m.id);
    assert.ok(indexOf(binaryOf(assembleAuto(m, [3, 0x0e])), [3, 0x0e, 0xff]) > 0);
  }
  assert.throws(() => autoSource(MODELS[0], [...Array(MAX_AUTO_PAGES + 1).keys()]));
  const e220 = model("PC-E220");
  assert.ok(e220.maxPages === 16 && model("PC-G850VS").maxPages === 64);
  assert.throws(() => new DumpSession(e220, 17));
  assert.throws(() => assembleAuto(e220, [0x10]));
  assert.ok(indexOf(binaryOf(assembleAuto(e220, [3])), [0xe6, 0x0f]) > 0);
  assert.ok(MODELS.every(m => m.monitorReadTakesEndOfFile === m.id.startsWith("PC-G850")));
});

test("a whole dump", () => {
  const m = model("PC-G850V");
  const rom = bytes(m.pages * PAGE_SIZE), baseRam = bytes(BASE_SIZE);
  const s = new DumpSession(m, m.pages);
  assert.ok(eq(s.nextMissing(), { page: 0, chunk: 0 }));
  assert.equal(s.pagesToSend(true).length, m.pages * 2);
  for (let p = 0; p < m.pages; p++) {
    const got = receive("*\r\n" + wOutput(m, p, 0, rom));
    assert.ok(got.length === 1 && got[0].ended);
    const r = s.accept(got[0], s.nextMissing());
    assert.ok(r.ok && eq(r.unit, { page: p, chunk: 0 }) && !r.warning, r.message);
  }
  assert.ok(eq(s.nextMissing(), BASE));
  assert.ok(eq(s.accept(receive(formatHex([[0, baseRam]]))[0]).unit, BASE));
  assert.ok(s.nextMissing() === undefined && s.missing().length === 0);
  assert.deepEqual(s.buildRom(), Uint8Array.from([...baseRam, ...rom]));
  assert.deepEqual(s.buildRom(false), rom);

  const again = s.accept(receive(wOutput(m, 3, 0, rom))[0]);
  assert.ok(again.ok && s.state({ page: 3, chunk: 0 }) === "verified" && again.message.includes("一致"), again.message);
  const broken = rom.slice(); broken[5 * PAGE_SIZE + 100] ^= 1;
  const differ = s.accept(receive(wOutput(m, 5, 0, broken))[0]);
  assert.ok(differ.ok && differ.warning && s.state({ page: 5, chunk: 0 }) === "conflict" && s.missing().length === 1);
  s.accept(receive(wOutput(m, 5, 0, rom))[0]);
  assert.ok(s.missing().length === 0);
  assert.deepEqual(s.buildRom(false), rom);
  const other = broken.slice(); other[7 * PAGE_SIZE] ^= 1;
  s.accept(receive(wOutput(m, 7, 0, other))[0]);
  assert.deepEqual(s.pagesToSend(false), [7]);
  assert.throws(() => s.exportG800());
  s.accept(receive(wOutput(m, 7, 0, rom))[0]);
  const files = s.exportG800();
  assert.equal(files.length, m.pages + 1);
  const page21 = readTransfers(files.find(f => f[0] === "rom15.txt")![1])[0].image();
  assert.ok("data" in page21 && page21.start === 0x1000);
  if (!("data" in page21)) return;
  assert.deepEqual(page21.data, rom.slice(21 * PAGE_SIZE, 22 * PAGE_SIZE));
});

test("bad transfers are not kept", () => {
  const m = model("PC-G850");
  const rom = bytes(m.pages * PAGE_SIZE);
  const s = new DumpSession(m, m.pages);
  const lines = wOutput(m, 1, 0, rom).split("\r\n");
  const bad = lines.slice(); bad[10] = bad[10].slice(0, 20) + (bad[10][20] === "0" ? "1" : "0") + bad[10].slice(21);
  const r1 = s.accept(receive(bad.join("\r\n"))[0]);
  assert.ok(!r1.ok && r1.message.includes("チェックサム"), r1.message);
  const gap = lines.slice(); gap.splice(500, 1);
  const r2 = s.accept(receive(gap.join("\r\n"))[0]);
  assert.ok(!r2.ok && r2.message.includes("抜けて"), r2.message);
  const receiver = new HexReceiver();
  receiver.feed(lines.slice(0, 100).join("\r\n") + "\r\n");
  assert.ok(receiver.active);
  const cut = receiver.flush()!;
  assert.ok(!s.accept(cut).ok && cut.errors.some(e => e.includes("終わりの行")));
  const noTag = formatHex([[m.tag, Uint8Array.from([0, 0, 0, 0, ...rom.slice(0, PAGE_SIZE)])]]);
  const r3 = s.accept(receive(noTag)[0]);
  assert.ok(!r3.ok && r3.message.includes("読めません"), r3.message);
  const r4 = s.accept(receive(formatHex([[0x2000, bytes(32)]]))[0]);
  assert.ok(!r4.ok && r4.message.includes("使いません"), r4.message);
  assert.ok(eq(s.nextMissing(), { page: 0, chunk: 0 }));
  const plain = s.accept(receive(formatHex([[0x1000, rom.slice(0, PAGE_SIZE)]]))[0], s.nextMissing());
  assert.ok(plain.ok && eq(plain.unit, { page: 0, chunk: 0 }) && plain.warning);
  assert.ok(!s.accept(receive(formatHex([[0x1000, rom.slice(0, PAGE_SIZE)]]))[0]).ok);
  const extra = s.accept(receive(wOutput(m, 18, 0, Uint8Array.from([...rom, ...rom.slice(0, PAGE_SIZE)])))[0]);
  assert.ok(extra.ok && extra.warning && extra.message.includes("頁 00 と同じ"), extra.message);
  assert.deepEqual(s.extraPages(), [18]);
});

test("8 KB models", () => {
  const m = model("PC-G801");
  const rom = bytes(m.pages * PAGE_SIZE);
  const s = new DumpSession(m, m.pages);
  assert.ok(m.chunksPerPage === 4 && m.tag === 0x01fc);
  const order = [...s.requiredUnits()];
  assert.ok(order.length === 16 && eq(order[1], { page: 0, chunk: 1 }));
  for (const u of order.reverse()) assert.ok(eq(s.accept(receive(wOutput(m, u.page, u.chunk, rom))[0]).unit, u));
  assert.deepEqual(s.buildRom(), rom);
  assert.equal(s.describe({ page: 2, chunk: 3 }), "頁 02 の F000h〜");
  assert.ok(eq(s.guessFromFileName("rom02-d000.ihx"), { page: 2, chunk: 1 }) && eq(s.guessFromFileName("base.txt"), BASE) && eq(s.guessFromFileName("rom0a.txt"), { page: 10, chunk: 0 }));
  const page = bytes(PAGE_SIZE); page.set(makeTag(2, 0xd0), m.tag);
  const fresh = new DumpSession(m, m.pages);
  assert.ok(!fresh.accept(receive(formatHex([[0, page]]))[0]).ok && fresh.state({ page: 2, chunk: 1 }) === "missing");
});

test("receiver", () => {
  const r = new HexReceiver();
  let ended = 0, done = 0;
  r.onFileEnded = () => ended++; r.onCompleted = () => done++;
  r.feed(formatHex([[0, new Uint8Array(64)]]) + "\x1a");
  assert.ok(done === 1 && ended === 1);

  const noEnd = receive(formatHex([[0x0ffc, new Uint8Array(20)]]).replace(":00000001FF\r\n", "") + "\x1a");
  assert.ok(noEnd.length === 1 && noEnd[0].errors.some(e => e.includes("終わりの行")));

  const r2 = new HexReceiver();
  const got: HexTransfer[] = [], other: string[] = [];
  r2.onCompleted = t => got.push(t); r2.onIgnored = l => other.push(l);
  r2.feed(formatHex([[0x0ffc, new Uint8Array(64)]]).split("\r\n").slice(0, 2).join("\r\n") + "\r\n#ROMDUMP 03\r\n" + formatHex([[0, new Uint8Array(64)]]));
  assert.ok(got.length === 2 && got[0].errors.length === 1 && got[1].errors.length === 0);
  assert.deepEqual(other, ["#ROMDUMP 03"]);

  const r3 = new HexReceiver();
  const ignored: string[] = [];
  r3.onIgnored = l => ignored.push(l);
  r3.feed("hello\r\n\r\n*\n");
  assert.ok(ignored.join() === "hello,*" && !r3.active);
});

test("an undecided base", () => {
  const m = model("PC-E220");
  const s = new DumpSession(m, 1);
  s.accept(receive(wOutput(m, 0, 0, bytes(PAGE_SIZE)))[0]);
  s.accept(receive(formatHex([[0, bytes(64)]]))[0]);
  assert.equal(s.missing().length, 0);
  s.accept(receive(formatHex([[0, bytes(64)]]))[0]);
  assert.ok(s.missing().length === 1 && s.missing()[0].includes("base"));
});
