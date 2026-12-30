// Puts a ROM dumped page by page, as g800 keeps it, into one ROM file: the 64 bytes of base, then the pages in order
// (the form the ROM file of the dump and the PC-G850 emulator take). The files are named as g800 and the dump tools
// name them: rom00, rom01 ... (the page in two hex digits) as binary (.bin) or as the Intel HEX the monitor's W writes
// (.txt, .ihx, .hex); on a machine with 8 KB of RAM a page may come as four pieces of 4 KB, rom00-c000 to rom00-f000
// (fu-sen/readrom); bank0.bin, bank1.bin ... (decimal, as PockEmul names them); and base (.bin or Intel HEX).
// The same files the PC-G850 emulator joins (its CHANGELOG 0.2.0); written here afresh.
import { L } from "../l10n";
import { hex4, parseRecord } from "./intelHex";
import { BASE_SIZE, PAGE_SIZE } from "./model";

const PIECE = 0x1000;
const HEX = [".txt", ".ihx", ".hex"];
/** The page counts of the models (PC-G801 4, PC-E200 5, PC-E220 8, PC-G800 series 16, PC-G850 18, G850S 19, G850V and VS 22). */
export const KNOWN_PAGE_COUNTS = [4, 5, 8, 16, 18, 19, 22];

export interface JoinedRom { rom: Uint8Array; pages: number; hasBase: boolean; used: string[]; ignored: string[] }

/**
 * Joins the files (by name, any case). Throws when no page 00 is there, a page is missing before a later one, a page
 * has not 16 KB, or an Intel HEX file is broken or has a gap.
 */
export function joinRom(files: ReadonlyMap<string, Uint8Array>): JoinedRom {
  const byName = new Map([...files].map(([name, data]) => [name.toLowerCase(), { name, data }]));
  const used: string[] = [];
  /** The first of the names that is there, noted as used. */
  const pick = (names: string[]) => { const n = names.find(x => byName.has(x)); const f = n === undefined ? undefined : byName.get(n)!; if (f) used.push(f.name); return f; };
  const has = (names: string[]) => names.some(n => byName.has(n));

  const romNames = (n: number) => { const p = `rom${n.toString(16).padStart(2, "0")}`; return { p, whole: [".bin", ...HEX].map(e => p + e), pieces: ["c000", "d000", "e000", "f000"].map(a => HEX.map(e => `${p}-${a}${e}`)) }; };
  const banks = !has(romNames(0).whole) && !romNames(0).pieces.some(has) && byName.has("bank0.bin");
  const exists = (n: number) => banks ? byName.has(`bank${n}.bin`) : has(romNames(n).whole) || romNames(n).pieces.some(has);
  const label = (n: number) => banks ? `bank${n}` : romNames(n).p;
  if (!exists(0)) throw new Error(L("rom00（または bank0.bin）が見つかりません。g800 の形の ROM のファイルを全部選んでください", "No rom00 (or bank0.bin) was found. Choose all the files of the ROM as g800 keeps it"));

  let pages = 0;
  while (exists(pages)) pages++;
  for (let n = pages + 1; n < 256; n++)
    if (exists(n)) throw new Error(L(`${label(pages)} がありません（${label(n)} はあります）`, `${label(pages)} is missing (${label(n)} is there)`));

  const parts: Uint8Array[] = [];
  const baseFile = pick(["base.bin", ...HEX.map(e => "base" + e)]);
  if (baseFile) {
    const b = isHex(baseFile.name) ? fromHex(baseFile.name, baseFile.data, BASE_SIZE) : baseFile.data;
    if (b.length < BASE_SIZE) throw new Error(L(`${baseFile.name} は ${b.length} バイトです（${BASE_SIZE} バイト以上のはず）`, `${baseFile.name} is ${b.length} bytes (it should be ${BASE_SIZE} or more)`));
    const head = new Uint8Array(BASE_SIZE);
    head.set(b.subarray(0, BASE_SIZE));   // g800's base.bin may be longer: the RAM image is its first 64 bytes
    parts.push(head);
  }
  for (let n = 0; n < pages; n++) {
    const { whole, pieces } = romNames(n);
    const file = pick(banks ? [`bank${n}.bin`] : whole);
    if (file) {
      const page = isHex(file.name) ? fromHex(file.name, file.data, PAGE_SIZE) : file.data;
      if (page.length !== PAGE_SIZE) throw new Error(L(`${file.name} は ${page.length} バイトです（16384 バイトのはず）`, `${file.name} is ${page.length} bytes (it should be 16384)`));
      parts.push(page);
      continue;
    }
    for (const names of pieces) {
      const piece = pick(names);
      if (!piece) throw new Error(L(`${names[0].slice(0, -4)} がありません（RAM 8KB の機種で吸い出した 1 頁は、-c000 から -f000 までの 4 つです）`, `${names[0].slice(0, -4)} is missing (a page dumped on an 8 KB RAM machine is the four from -c000 to -f000)`));
      parts.push(fromHex(piece.name, piece.data, PIECE));
    }
  }
  const rom = new Uint8Array(parts.reduce((s, p) => s + p.length, 0));
  parts.reduce((at, p) => (rom.set(p, at), at + p.length), 0);
  const usedSet = new Set(used);
  return { rom, pages, hasBase: baseFile !== undefined, used, ignored: [...files.keys()].filter(n => !usedSet.has(n)) };
}

const isHex = (name: string) => HEX.some(e => name.toLowerCase().endsWith(e));

/** The size bytes from the lowest address of an Intel HEX file; each line is read from its ':' (a line number may come before). */
function fromHex(name: string, data: Uint8Array, size: number): Uint8Array {
  const records: { address: number; data: Uint8Array }[] = [];
  for (const line of new TextDecoder("latin1").decode(data).split(/[\r\n\x1a]+/)) {
    const at = line.indexOf(":");
    if (at < 0) continue;
    const { record, error } = parseRecord(line.slice(at));
    if (!record) throw new Error(`${name}: ${error}`);
    if (record.type === 1) break;
    if (record.type === 0 && record.data.length !== 0) records.push(record);
  }
  if (records.length === 0) throw new Error(L(`${name} にデータがありません`, `${name} has no data`));
  const start = Math.min(...records.map(r => r.address));
  const out = new Uint8Array(size), seen = new Uint8Array(size);
  for (const r of records)
    for (let i = 0; i < r.data.length; i++) { const k = r.address - start + i; if (k < size) { out[k] = r.data[i]; seen[k] = 1; } }
  const missing = seen.length - seen.reduce((s, x) => s + x, 0);
  if (missing !== 0) throw new Error(L(`${name}: ${hex4(start)}h からの ${size} バイトのうち ${missing} バイトがありません（吸い出しが途中で切れていませんか）`,
    `${name}: ${missing} of the ${size} bytes from ${hex4(start)}h are missing (did the dump stop early?)`));
  return out;
}
