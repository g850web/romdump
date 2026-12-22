// Port of pc-g850_tools/RomDump/src/G850RomDump.Core/DumpSession.cs (2026-12-22). The Windows app keeps every
// transfer in a folder (received/*.hex); here the page keeps them in the browser (store.ts) and reads them back
// through accept() with the unit they were kept under.
import { L } from "../l10n";
import { readTag } from "./helper";
import { formatHex, hex2, hex4, HexTransfer } from "./intelHex";
import { BASE_COMMAND, BASE_SIZE, crc32, hex8, PAGE_SIZE, PocketModel, RUN_COMMAND } from "./model";

/** One part of the dump: a page (or a 4 KiB part of it on the 8 KiB models), or the 64 bytes at 0000h (page -1). */
export interface Unit { readonly page: number; readonly chunk: number }
export const BASE: Unit = { page: -1, chunk: 0 };
export const isBase = (u: Unit): boolean => u.page < 0;
const key = (u: Unit): string => `${u.page}:${u.chunk}`;

export type UnitState = "missing" | "once" | "verified" | "conflict";

/** One content received for a unit, and how many times it came. */
export interface Candidate { readonly data: Uint8Array; count: number }

export interface AcceptResult { ok: boolean; unit?: Unit; message: string; warning: boolean }

const same = (a: Uint8Array, b: Uint8Array): boolean => a.length === b.length && a.every((x, i) => x === b[i]);

/** The pages received so far. */
export class DumpSession {
  private readonly units = new Map<string, Candidate[]>();

  constructor(readonly model: PocketModel, readonly pageCount: number) {
    if (pageCount < 1 || pageCount > model.maxPages) throw new RangeError(L(`${model.id} の頁数は 1〜${model.maxPages} にしてください`, `The page count of the ${model.id} is 1 to ${model.maxPages}`));
  }

  *requiredUnits(): Generator<Unit> {
    for (let p = 0; p < this.pageCount; p++)
      for (let c = 0; c < this.model.chunksPerPage; c++) yield { page: p, chunk: c };
  }

  /** The first page part not received yet, then the base; undefined when everything is there. */
  nextMissing(): Unit | undefined {
    for (const u of this.requiredUnits()) if (!this.units.has(key(u))) return u;
    return this.units.has(key(BASE)) ? undefined : BASE;
  }

  state(unit: Unit): UnitState {
    const list = this.units.get(key(unit));
    if (!list) return "missing";
    if (list.length > 1) return "conflict";
    return list[0].count >= 2 ? "verified" : "once";
  }

  count(unit: Unit): number { return (this.units.get(key(unit)) ?? []).reduce((s, c) => s + c.count, 0); }

  /** The content received most often; undefined when missing or when two contents came equally often. */
  best(unit: Unit): Candidate | undefined {
    const list = this.units.get(key(unit));
    if (!list) return undefined;
    const top = Math.max(...list.map(c => c.count));
    const tops = list.filter(c => c.count === top);
    return tops.length === 1 ? tops[0] : undefined;
  }

  /** A whole page, or undefined when a part of it is missing or undecided. */
  page(page: number): Uint8Array | undefined {
    const data = new Uint8Array(PAGE_SIZE);
    for (let c = 0; c < this.model.chunksPerPage; c++) {
      const best = this.best({ page, chunk: c });
      if (!best) return undefined;
      data.set(best.data, c * this.model.chunkSize);
    }
    return data;
  }

  /**
   * The pages for the automatic helper: those with a part missing or undecided, or every page when nothing is
   * missing (to check them again). With twice, the list goes round two times so that each page can be compared.
   */
  pagesToSend(twice: boolean): number[] {
    const all = [...Array(this.pageCount).keys()];
    let pages = all.filter(p => [...Array(this.model.chunksPerPage).keys()].some(c => !this.best({ page: p, chunk: c })));
    if (pages.length === 0) pages = all;
    return twice ? [...pages, ...pages] : pages;
  }

  /** The pages kept beyond pageCount (received with a larger page number than the setting). */
  extraPages(): number[] {
    return [...new Set([...this.units.keys()].map(k => +k.split(":")[0]).filter(p => p >= this.pageCount))].sort((a, b) => a - b);
  }

  describe(unit: Unit): string {
    if (isBase(unit)) return L("base（0000h〜003Fh）", "base (0000h-003Fh)");
    if (this.model.chunksPerPage === 1) return L(`頁 ${hex2(unit.page)}`, `page ${hex2(unit.page)}`);
    const at = hex4(0xC000 + unit.chunk * this.model.chunkSize);
    return L(`頁 ${hex2(unit.page)} の ${at}h〜`, `page ${hex2(unit.page)} from ${at}h`);
  }

  /**
   * Decides what a transfer is and keeps it.
   * @param assumed The unit for a transfer without a tag: only when it is known for sure (the unit it was kept under,
   * or the name of an imported file). Never a guess such as the next missing page: a tag line lost on the way would put
   * a page under another number.
   */
  accept(transfer: HexTransfer, assumed?: Unit): AcceptResult {
    const result = this.classify(transfer, assumed);
    if (!result.ok || !result.data) return result;
    const unit = result.unit!, data = result.data;
    const k = key(unit);
    let list = this.units.get(k);
    if (!list) this.units.set(k, list = []);
    let found = list.find(c => same(c.data, data));
    let message: string;
    let warning = result.warning;
    if (!found) {
      list.push(found = { data, count: 0 });
      message = list.length === 1 ? L(`${this.describe(unit)} を受け取りました`, `Received ${this.describe(unit)}`)
        : L(`${this.describe(unit)} が前に受け取ったものと違います（もう一度吸い出して、多いほうを使います）`, `${this.describe(unit)} differs from what came before (dump it again; the one that comes more often is used)`);
      warning ||= list.length > 1;
    } else message = L(`${this.describe(unit)} が前と一致しました（${found.count + 1} 回目）`, `${this.describe(unit)} matches what came before (${found.count + 1} times)`);
    found.count++;
    message += L(`。CRC32 ${hex8(crc32(data))}`, `. CRC32 ${hex8(crc32(data))}`);
    if (result.message.length !== 0) message += L("。", ". ") + result.message;
    if (!isBase(unit) && unit.page > 0) {
      const page = this.page(unit.page);
      if (page) {
        if (page.every(b => b === 0xff)) { message += L("。すべて FFh（空き）です。頁数を超えているかもしれません", ". It is all FFh (empty); the page count may be too large"); warning = true; }
        else {
          const twin = [...Array(unit.page).keys()].find(q => { const other = this.page(q); return other !== undefined && same(page, other); });
          if (twin !== undefined) { message += L(`。頁 ${hex2(twin)} と同じ中身です。頁数を超えているかもしれません`, `. It is the same as page ${hex2(twin)}; the page count may be too large`); warning = true; }
        }
      }
    }
    return { ok: true, unit, message, warning };
  }

  private classify(transfer: HexTransfer, assumed?: Unit): AcceptResult & { data?: Uint8Array } {
    const image = transfer.image();
    if ("problem" in image)
      return { ok: false, message: L(`受け取ったデータに誤りがあります（${image.problem}）。もう一度 W を実行してください`, `The data that came has an error (${image.problem}). Run W again`), warning: true };
    const { start, data } = image;
    const end = start + data.length - 1;
    const range = L(`${hex4(start)}h〜${hex4(end)}h`, `${hex4(start)}h-${hex4(end)}h`);
    if (start === 0 && data.length === BASE_SIZE) return { ok: true, unit: BASE, data, message: "", warning: false };

    const m = this.model, buffer = m.buffer, size = m.chunkSize, tag = m.tag;
    if (start === tag && end >= buffer + size - 1) {
      const t = readTag(data.slice(tag - start, tag - start + 4));
      if (!t)
        return { ok: false, message: L(`${range} を受け取りましたが、頁の番号（${hex4(tag)}h〜${hex4(buffer - 1)}h）が読めません。${RUN_COMMAND} で頁を写してから ${m.dumpCommand} を実行してください`,
          `Received ${range}, but the page number (${hex4(tag)}h-${hex4(buffer - 1)}h) cannot be read. Copy the page with ${RUN_COMMAND}, then run ${m.dumpCommand}`), warning: true };
      const offset = (t.sourceHigh - 0xC0) << 8;
      if (offset < 0 || offset % size !== 0 || offset >= PAGE_SIZE)
        return { ok: false, message: L(`頁の番号の中のアドレス ${hex2(t.sourceHigh)}00h が合いません。機種の設定を確かめてください`, `The address ${hex2(t.sourceHigh)}00h in the page number does not fit. Check the model`), warning: true };
      const unit = { page: t.page, chunk: offset / size };
      const over = t.page >= this.pageCount;
      return { ok: true, unit, data: data.slice(buffer - start, buffer - start + size), warning: over,
        message: over ? L(`設定の頁数 ${this.pageCount} を超える頁です（ROM には入りません）`, `The page is beyond the page count ${this.pageCount} (it does not go into the ROM)`) : "" };
    }
    if (start === buffer && data.length === size) {
      if (!assumed || isBase(assumed))
        return { ok: false, message: L(`${range} には頁の番号がありません。${m.dumpCommand} で番号ごと送ってください`, `${range} has no page number. Send it with the number by ${m.dumpCommand}`), warning: true };
      return { ok: true, unit: assumed, data, message: L("頁の番号がないので、この頁として扱いました", "It has no page number, so it was taken as this page"), warning: true };
    }
    return { ok: false, message: L(`${range} を受け取りましたが、吸い出しには使いません（頁は ${m.dumpCommand}、base は ${BASE_COMMAND}）`, `Received ${range}, but it is not used for the dump (pages by ${m.dumpCommand}, the base by ${BASE_COMMAND})`), warning: true };
  }

  /** Guesses the unit from the name of a file saved by another tool: rom05.txt, rom05-d000.ihx, base.txt. */
  guessFromFileName(fileName: string): Unit | undefined {
    const name = fileName.replace(/\.[^.]*$/, "").toLowerCase();
    if (name === "base") return BASE;
    const m = /^rom([0-9a-f]{2})(?:-([c-f][0-9a-f]{3}))?$/.exec(name);
    if (!m) return undefined;
    const page = parseInt(m[1], 16);
    const chunk = m[2] ? (parseInt(m[2], 16) - 0xC000) / this.model.chunkSize : 0;
    return Number.isInteger(chunk) && chunk >= 0 && chunk < this.model.chunksPerPage ? { page, chunk } : undefined;
  }

  /** What still keeps the ROM image from being made; empty when it can be made. */
  missing(): string[] {
    const problems: string[] = [];
    const undecided = (u: Unit) => L(`${this.describe(u)} は違う中身が同じ回数ずつ来ています。もう一度吸い出してください`, `${this.describe(u)} came with different contents equally often. Dump it again`);
    for (const u of this.requiredUnits()) {
      if (this.state(u) === "missing") problems.push(L(`${this.describe(u)} がまだありません`, `${this.describe(u)} has not come yet`));
      else if (!this.best(u)) problems.push(undecided(u));
    }
    // The base may be left out, but not when it came twice with different contents (then which is right is unknown).
    if (this.state(BASE) !== "missing" && !this.best(BASE)) problems.push(undecided(BASE));
    return problems;
  }

  /** The ROM image the emulator reads: the base (when received) and the pages in order. */
  buildRom(withBase = true): Uint8Array {
    const missing = this.missing();
    if (missing.length !== 0) throw new Error(missing[0]);
    const base = withBase ? this.best(BASE)?.data : undefined;
    const rom = new Uint8Array((base?.length ?? 0) + this.pageCount * PAGE_SIZE);
    if (base) rom.set(base);
    for (let p = 0; p < this.pageCount; p++) rom.set(this.page(p)!, (base?.length ?? 0) + p * PAGE_SIZE);
    return rom;
  }

  /** base.txt and rom00.txt... as g800 takes them (Intel HEX as the W command makes them). */
  exportG800(): [name: string, text: string][] {
    const missing = this.missing();
    if (missing.length !== 0) throw new Error(missing[0]);
    const files: [string, string][] = [];
    const base = this.best(BASE);
    if (base) files.push(["base.txt", formatHex([[0, base.data]])]);
    // The 32 KiB models were sent with W1000,4FFF and the 8 KiB ones put together at 0000h (the references do so).
    const origin = this.model.smallRam ? 0x0000 : 0x1000;
    for (let p = 0; p < this.pageCount; p++) files.push([`rom${p.toString(16).padStart(2, "0")}.txt`, formatHex([[origin, this.page(p)!]])]);
    return files;
  }
}
