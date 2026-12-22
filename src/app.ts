// Port of pc-g850_tools/RomDump/src/G850RomDump.Gui/MainForm.cs (2026-12-22): the same steps, checks and messages,
// with Web Serial for the COM port and the browser's storage (store.ts) for the folder.
import { L } from "./l10n";
import { assembleAuto, assembleManual, autoHex, autoSource, binaryOf, helperSource, manualHex, NG_LINE, ORIGIN, readIdLine, typingList } from "./core/helper";
import { hex2, hex4, HexReceiver, HexTransfer, readTransfers } from "./core/intelHex";
import { AUTO_USER_COMMAND, BASE_COMMAND, BASE_SIZE, crc32, hex8, MODELS, PocketModel, RUN_COMMAND } from "./core/model";
import { joinRom, KNOWN_PAGE_COUNTS } from "./core/joinRom";
import { BASE, DumpSession, isBase, Unit } from "./core/session";
import { latin1, SerialLink, serialSupported } from "./serial";
import { forget, keep, keptFor } from "./store";
import { $, applyLanguage, beep, confirmBox, download, initLanguage, logLine, minSec, n0, notice, onDrop, renderSteps, showStatus } from "./ui";

const BAUDS = [1200, 2400, 4800, 9600];
/** A transfer with no data for this long is ended (the user pressed BREAK, or the cable came off). */
const SILENCE = 8000;
const SETTINGS = "g850-romdump-settings", LANGUAGE = "g850-romdump-language";

const modelBox = $<HTMLSelectElement>("model"), pagesBox = $<HTMLInputElement>("pages"), baudBox = $<HTMLSelectElement>("baud"), flowBox = $<HTMLSelectElement>("flow");
const autoMode = $<HTMLInputElement>("auto"), manualMode = $<HTMLInputElement>("manual"), twice = $<HTMLInputElement>("twice");
const connect = $<HTMLButtonElement>("connect"), sendHelper = $<HTMLButtonElement>("sendHelper"), showList = $<HTMLButtonElement>("showList");
const importButton = $<HTMLButtonElement>("import"), importFile = $<HTMLInputElement>("importFile"), buildRomButton = $<HTMLButtonElement>("buildRom");
const exportButton = $<HTMLButtonElement>("exportG800"), clearButton = $<HTMLButtonElement>("clear");
const next = $("next"), guide = $("guide"), units = $("units"), progress = $<HTMLProgressElement>("progress"), progressText = $("progressText");
const logBox = $<HTMLTextAreaElement>("log");

const receiver = new HexReceiver();
let serial: SerialLink | undefined;
let session: DumpSession | undefined;
let lastData = 0;
let sending = false, loading = false;
/** Counts the calls of openSession: only the latest one sets the session. */
let opening = 0;
/** The pages in the automatic helper last sent (undefined when none is waiting to run), and the parts received since. */
let sentPages: number[] | undefined;
let sentParts = 0, receivedParts = 0;
let expectedInfo = "INFO:0100-…";

const model = (): PocketModel => MODELS[modelBox.selectedIndex] ?? MODELS[0];
const baud = (): number => BAUDS[baudBox.selectedIndex] ?? 4800;
const log = (text: string) => logLine(logBox, text);
const mark = (ok: boolean, warning: boolean) => ok ? (warning ? "△ " : "○ ") : "× ";

// ---- settings ----
interface AppSettings { model?: string; pages?: Record<string, number>; baud?: number; flow?: number; manual?: boolean; twice?: boolean }
let pagesFor: Record<string, number> = {};

function loadSettings(): void {
  let s: AppSettings = {};
  try { s = JSON.parse(localStorage.getItem(SETTINGS) ?? "{}"); } catch { /* start afresh */ }
  loading = true;
  modelBox.selectedIndex = Math.max(0, MODELS.findIndex(m => m.id === s.model));
  pagesFor = s.pages ?? {};
  setPages(pagesFor[model().id] ?? model().pages);
  baudBox.selectedIndex = Math.max(0, BAUDS.indexOf(s.baud ?? 4800));
  flowBox.selectedIndex = s.flow === 1 ? 1 : 0;
  manualMode.checked = s.manual ?? false; autoMode.checked = !manualMode.checked;
  twice.checked = s.twice ?? false;
  loading = false;
}

function saveSettings(): void {
  pagesFor[model().id] = +pagesBox.value;
  const s: AppSettings = { model: model().id, pages: pagesFor, baud: baud(), flow: flowBox.selectedIndex, manual: manualMode.checked, twice: twice.checked };
  localStorage.setItem(SETTINGS, JSON.stringify(s));
}

/** Sets the page count within what the model's port can pick (16 on port 19h). */
function setPages(value: number): void {
  const m = model();
  pagesBox.max = String(m.maxPages);
  pagesBox.value = String(Math.min(Math.max(value <= 0 ? m.maxPages : value, 1), m.maxPages));
}

function fillLists(): void {
  const [mi, bi, fi] = [modelBox.selectedIndex, baudBox.selectedIndex, flowBox.selectedIndex];
  modelBox.replaceChildren(...MODELS.map(m => new Option(L(m.ja, m.en))));
  baudBox.replaceChildren(...BAUDS.map(b => new Option(String(b))));
  flowBox.replaceChildren(...[L("RS/CS（RTS/CTS）", "RS/CS (RTS/CTS)"), L("なし", "none")].map(f => new Option(f)));
  if (mi >= 0) { modelBox.selectedIndex = mi; baudBox.selectedIndex = bi; flowBox.selectedIndex = fi; }
}

// ---- session ----
function modelChanged(): void {
  if (loading) return;
  loading = true;
  const m = model();
  setPages(pagesFor[m.id] ?? (m.pages !== 0 ? m.pages : Math.min(+pagesBox.value, m.maxPages)));
  loading = false;
  void openSession();
}

/** Makes the session for the model and reads back what this browser kept for it. */
async function openSession(): Promise<void> {
  const m = model(), pages = +pagesBox.value, mine = ++opening;
  try {
    const s = new DumpSession(m, pages);
    let read = 0;
    const kept = await keptFor(m.id);
    if (mine !== opening) return;   // the model or page count changed meanwhile: the newer call opens it
    for (const k of kept) {
      const t = readTransfers(k.raw)[0];
      if (!t) continue;
      const r = s.accept(t, k.unit);
      if (r.ok) read++;
      else log(`△ ${r.message}`);
    }
    session = s;
    sentPages = undefined;
    log(L(`${m.id}（${pages} 頁）を開きました`, `Opened the ${m.id} (${pages} pages)`) + (read !== 0 ? L(`。前に受け取った ${read} 個を読み直しました`, `. Read back ${read} parts received before`) : ""));
    saveSettings();
  } catch (e) {
    if (mine !== opening) return;
    session = undefined;
    log(L("開けません: ", "Cannot open: ") + (e as Error).message);
  }
  showPagesNote();
  updateAll();
}

function showPagesNote(): void {
  const m = model();
  $("pagesNote").textContent = m.pages === 0 ? L("この機種の頁数は確かめていません。頁 00 と同じ中身が来たら、そこまでです", "The page count of this model is not checked. When a page comes the same as page 00, the ROM ends before it")
    : m.smallRam ? L("1 頁を 4KB ずつ 4 回に分けて吸い出します", "Each page is dumped in four parts of 4 KB") : "";
}

// ---- serial ----
async function toggleConnection(): Promise<void> {
  if (serial) { await closeSerial(); log(L("切断しました", "Disconnected")); updateAll(); return; }
  try {
    const link = await SerialLink.open({ baudRate: baud(), flow: flowBox.selectedIndex === 0 ? "hardware" : "none" },
      data => { lastData = Date.now(); receiver.feed(latin1(data)); },
      message => { log(L(`ポートが使えなくなりました（${message}）。ケーブルを確かめて、もう一度［接続］してください`, `The port went away (${message}). Check the cable and connect again`)); serial = undefined; updateAll(); });
    if (!link) return;
    serial = link;
    log(L(`ポート ${link.name} を開きました（${baud()} bps、フロー制御 ${flowBox.value}）`, `Opened the port ${link.name} (${baud()} bps, flow control ${flowBox.value})`));
  } catch (e) {
    await notice(L(`ポートを開けません。\n${(e as Error).message}`, `Cannot open the port.\n${(e as Error).message}`));
  }
  updateAll();
}

async function closeSerial(): Promise<void> {
  const s = serial; serial = undefined;
  await s?.close();
}

function tick(): void {
  if (Date.now() - lastData <= SILENCE) return;
  if (receiver.active) {
    log(L(`${SILENCE / 1000} 秒データが来ないので、受信を打ち切りました`, `No data for ${SILENCE / 1000} seconds: the transfer was ended`));
    receiver.flush();
  }
  // BREAK on the machine stops the automatic helper before its end-of-file code: the run is over all the same.
  if (sentPages && receivedParts > 0) {
    log(L(`本体からのデータが止まりました（本体の BREAK で止めたようです）。足りない分は、もう一度 R ↵ →［補助プログラムを送る］→ ${RUN_COMMAND} ↵ で送れます`,
      `The data from the machine stopped (BREAK on the machine, it seems). Send what is missing with R ↵ → [Send the helper] → ${RUN_COMMAND} ↵ again`));
    sentPages = undefined;
    updateAll();
  }
}

const expectedBytes = (t: HexTransfer): number => t.records.length !== 0 && t.records[0].address < 0x40 ? BASE_SIZE : model().chunkSize + 4;

receiver.onProgress = t => {
  const expected = expectedBytes(t), got = t.byteCount;
  progress.value = Math.min(1000, Math.max(0, Math.floor(got * 1000 / Math.max(1, expected))));
  const elapsed = Date.now() - t.started.getTime();
  const eta = got > 256 && got < expected ? L(`、残り約 ${minSec(elapsed * (expected - got) / got)}`, `, about ${minSec(elapsed * (expected - got) / got)} left`) : "";
  progressText.textContent = (sentPages ? L(`全体 ${receivedParts + 1} / ${sentParts}　`, `part ${receivedParts + 1} of ${sentParts}  `) : "")
    + L(`受信中 ${n0(got)} / ${n0(expected)} バイト（${minSec(elapsed)}${eta}）`, `receiving ${n0(got)} / ${n0(expected)} bytes (${minSec(elapsed)}${eta})`)
    + (t.errors.length !== 0 ? L(`　誤り ${t.errors.length} 行`, `  ${t.errors.length} bad lines`) : "");
};

receiver.onCompleted = t => void completed(t);
async function completed(t: HexTransfer): Promise<void> {
  const s = session;
  if (!s) { log(L("機種の準備ができていないので、受け取ったものを捨てました", "Nothing is open, so what came was dropped")); return; }
  const result = s.accept(t);
  log(mark(result.ok, result.warning) + result.message);
  if (result.ok) {
    try { await keep({ model: s.model.id, unit: result.unit!, raw: t.raw, time: Date.now() }); }
    catch (e) { log(L(`△ このブラウザーに保存できませんでした（${(e as Error).message}）。ページを閉じると消えます`, `△ Could not keep it in this browser (${(e as Error).message}); it is lost when the page is closed`)); }
  }
  progress.value = result.ok ? 1000 : 0;
  progressText.textContent = result.ok ? L(`受け取りました: ${s.describe(result.unit!)}`, `Received: ${s.describe(result.unit!)}`) : L("受け取れませんでした（ログを見てください）", "Not received (see the log)");
  if (sentPages) {
    receivedParts++;
    if (!result.ok || result.warning) beep("warn");   // the automatic run goes on by itself
  } else beep(result.ok && !result.warning ? "ok" : "warn");
  updateAll();
}

/** A line outside the Intel HEX: the automatic helper's first line, its NG, or anything else. */
receiver.onIgnored = text => {
  if (text.trim() === NG_LINE) {
    log(L(`× 本体の補助プログラムが正しく入っていません（R の途中で止まったようです）。R ↵ →［補助プログラムを送る］で入れ直し、${expectedInfo} と出てから ${RUN_COMMAND} ↵ と打ってください`,
      `× The helper on the machine is broken (R stopped half way, it seems). Type R ↵, press [Send the helper], and type ${RUN_COMMAND} ↵ once ${expectedInfo} shows`));
    sentPages = undefined;
    beep("error");
    void notice(L(`本体の補助プログラムが正しく入っていませんでした。何も送っていません。\n\nR ↵ と打ってから［補助プログラムを送る］で入れ直し、本体に ${expectedInfo} と出たのを確かめてから ${RUN_COMMAND} ↵ と打ってください。`,
      `The helper on the machine was broken. Nothing was sent.\n\nType R ↵, put the helper in again with [Send the helper], and when the machine shows ${expectedInfo}, type ${RUN_COMMAND} ↵.`));
    updateAll();
    return;
  }
  const pages = readIdLine(text);
  if (pages) {
    const names = pages.length === 0 ? L("base だけ", "the base only") : pages.map(hex2).join(" ");
    if (sentPages && pages.join() !== sentPages.join()) {
      log(L(`△ 本体の補助プログラムは、PC が今送ったものと違います（本体: ${names}）。R が途中で止まって前のものが残っている、などが考えられます。このまま受け取り、終わったら足りない頁を数えます`,
        `△ The helper on the machine is not the one just sent (machine: ${names}); R may have stopped and left the old one. It is received all the same, and the missing pages are counted at the end`));
      beep("warn");
    } else log(L(`本体が送り始めました（${names}）`, `The machine started sending (${names})`));
    sentPages = pages; sentParts = pages.length * model().chunksPerPage + 1; receivedParts = 0;
    updateAll();
    return;
  }
  log(L(`（受信）${text}`, `(received) ${text}`));
};

/** The automatic helper has sent everything (the end-of-file code came). */
receiver.onFileEnded = () => {
  const s = session;
  if (!sentPages || !s) return;
  sentPages = undefined;
  const missing = s.missing();
  const baseMissing = s.state(BASE) === "missing";
  log(missing.length === 0 ? L("本体が送り終えました。すべてそろいました", "The machine has sent everything. All is here")
    : L(`本体が送り終えました。足りないものが ${missing.length} 個あります。もう一度 R ↵ →［補助プログラムを送る］→ ${RUN_COMMAND} ↵ で、その分だけ送ります`,
      `The machine has sent everything. ${missing.length} parts are missing: R ↵ → [Send the helper] → ${RUN_COMMAND} ↵ again sends just those`));
  progressText.textContent = L("本体が送り終えました", "The machine has sent everything");
  if (missing.length === 0) progress.value = 1000;
  beep(missing.length === 0 && !baseMissing ? "ok" : "warn");
  updateAll();
};

/** The pages for the automatic helper: the missing ones, nothing when only the base is missing, or all again to check. */
function autoList(): number[] {
  const s = session!;
  if ([...s.requiredUnits()].every(u => s.best(u)) && !s.best(BASE)) return [];
  return s.pagesToSend(twice.checked);
}

/** About how long the parts take: 16 bytes make a line of 45 characters, 10 bits each. */
const minutes = (parts: number): number => parts * ((model().chunkSize + 4) / 16 * 45 + 20) * 10 / baud() / 60;
const mins = (parts: number): string => minutes(parts).toFixed(0);
const autoWhat = (list: number[]) => list.length === 0 ? L("base だけ", "the base only") : L(`${list.length} 頁と base`, `${list.length} pages and the base`);

async function sendHelperNow(): Promise<void> {
  const link = serial;
  if (!link) { await notice(L("先に［接続］してください。", "Connect first.")); return; }
  if (!session) return;
  const m = model(), auto = autoMode.checked;
  const list = auto ? autoList() : undefined;
  const what = auto ? L(`「おまかせ」の補助プログラム（${autoWhat(list!)}を送る）`, `automatic helper (sends ${autoWhat(list!)})`) : L("補助プログラム", "helper");
  if (!await confirmBox(L(`本体のモニタで ${auto ? AUTO_USER_COMMAND : m.userCommand} ↵ のあと R ↵ を打ちましたか？\n［OK］で ${m.id} 用の${what}を送ります。`,
    `Did you type ${auto ? AUTO_USER_COMMAND : m.userCommand} ↵ and then R ↵ in the machine's monitor?\n[OK] sends the ${what} for the ${m.id}.`), "OK", L("キャンセル", "Cancel"))) return;
  const hex = auto ? autoHex(m, list!) : manualHex(m);
  const size = binaryOf(auto ? assembleAuto(m, list!) : assembleManual(m)).length;
  const lines = hex.split("\r\n").filter(l => l.length !== 0);
  sending = true; updateAll();
  try {
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i] + "\r\n";
      await link.write(Uint8Array.from(line, c => c.charCodeAt(0)));
      progressText.textContent = L(`補助プログラムを送っています ${i + 1} / ${lines.length} 行`, `Sending the helper, line ${i + 1} of ${lines.length}`);
      progress.value = Math.floor((i + 1) * 1000 / lines.length);
      // The pocket computer reads the SIO by program and loses what comes while it handles a line: wait for the line
      // to leave and then a little more.
      await new Promise(r => setTimeout(r, line.length * 10 * 1000 / baud() + 150));
    }
    // The end-of-file code only where R waits for it: elsewhere it would end the next R at once.
    if (m.monitorReadTakesEndOfFile) await link.write(Uint8Array.of(0x1a));
    expectedInfo = `INFO:0100-${hex4(ORIGIN + size - 1)}`;
    log(L(`${what}（${size} バイト）を送りました。本体に ${expectedInfo} と出れば入っています。エラーが出たら R ↵ からやり直してください`,
      `Sent the ${what} (${size} bytes). It is in when the machine shows ${expectedInfo}. On an error start again from R ↵`));
    progressText.textContent = L("補助プログラムを送りました", "Sent the helper");
    if (auto) {
      sentPages = list; sentParts = list!.length * m.chunksPerPage + 1; receivedParts = 0;
      log(L(`本体で ${RUN_COMMAND} ↵ と打つと送り始めます（約 ${mins(sentParts)} 分）。止めるときは BREAK を押し続けます`,
        `Type ${RUN_COMMAND} ↵ on the machine to start (about ${mins(sentParts)} minutes). Hold BREAK to stop`));
    }
  } catch (e) {
    log(L(`送れませんでした: ${(e as Error).message}（本体が R で待っているか、ケーブルとフロー制御を確かめてください）`,
      `Could not send: ${(e as Error).message} (check that the machine waits in R, and the cable and flow control)`));
  } finally { sending = false; updateAll(); }
}

// ---- buttons ----
async function showTypingList(): Promise<void> {
  if (!session) return;
  const m = model(), auto = autoMode.checked;
  const list = auto ? autoList() : undefined;
  const binary = binaryOf(auto ? assembleAuto(m, list!) : assembleManual(m));
  const user = auto ? AUTO_USER_COMMAND : m.userCommand;
  const text = [
    L(`${m.id} 用の${auto ? `「おまかせ」の補助プログラム（${autoWhat(list!)}を送る）` : "補助プログラム"}（${binary.length} バイト）`,
      `The ${auto ? `automatic helper (sends ${autoWhat(list!)})` : "helper"} for the ${m.id} (${binary.length} bytes)`),
    ...(auto ? [L("打ち込むより［補助プログラムを送る（R）］のほうが楽です。最後の FF までの部分が送る頁の一覧です", "[Send the helper (R)] is easier than typing. The bytes up to the last FF are the list of pages")] : []),
    "",
    L(`1. モニタで ${user} ↵`, `1. In the monitor: ${user} ↵`),
    L("2. S0100 ↵ と打ち、下のバイトを 2 けたずつ打っては ↵ を押す", "2. Type S0100 ↵, then each byte below as two digits and ↵"),
    L("3. 最後のバイトの ↵ のあと BREAK", "3. After the ↵ of the last byte, BREAK"),
    L("4. D0100 ↵ で表示し、( ) の中の合計が下の表と同じか確かめる（↓ で次へ。最後の行は、残りのメモリが 00 のときだけ同じになります）",
      "4. Show them with D0100 ↵ and check that the sums in ( ) are those below (↓ for the next line; the last line matches only when the rest of the memory is 00)"),
    "",
    typingList(binary),
    "",
    L("ソース（g850asm の書き方）:", "Source (g850asm):"),
    auto ? autoSource(m, list!) : helperSource(m),
  ].join("\n");
  if (auto) {
    sentPages = list; sentParts = list!.length * m.chunksPerPage + 1; receivedParts = 0;
    expectedInfo = `INFO:0100-${hex4(ORIGIN + binary.length - 1)}`;
    updateNext();
  }
  await notice(text, true);
}

/** Files from other tools: the tag decides the page; without it the name (rom05.txt, rom05-d000.ihx, base.txt). */
async function importFiles(files: File[]): Promise<void> {
  const s = session;
  if (!s) return;
  for (const file of files.sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()))) {
    let transfers: HexTransfer[];
    try { transfers = readTransfers(latin1(new Uint8Array(await file.arrayBuffer()))); }
    catch (e) { log(L(`${file.name}: 読めません（${(e as Error).message}）`, `${file.name}: cannot read it (${(e as Error).message})`)); continue; }
    if (transfers.length === 0) { log(L(`${file.name}: × Intel HEX の行がありません`, `${file.name}: × no Intel HEX lines`)); continue; }
    const guess = transfers.length === 1 ? s.guessFromFileName(file.name) : undefined;
    for (const t of transfers) {
      const r = s.accept(t, guess);
      log(`${file.name}: ${mark(r.ok, r.warning)}${r.message}`);
      if (r.ok) await keep({ model: s.model.id, unit: r.unit!, raw: t.raw, time: Date.now() }).catch(e => log(L(`△ 保存できませんでした: ${e.message}`, `△ Could not keep it: ${e.message}`)));
    }
  }
  updateAll();
}

async function buildRom(): Promise<void> {
  const s = session;
  if (!s) return;
  const missing = s.missing();
  if (missing.length !== 0) {
    await notice(L("まだ作れません。\n\n", "It cannot be made yet.\n\n") + missing.slice(0, 12).join("\n") + (missing.length > 12 ? L(`\nほか ${missing.length - 12} 件`, `\nand ${missing.length - 12} more`) : ""));
    return;
  }
  const once = [...s.requiredUnits()].filter(u => s.state(u) === "once").length;
  if (once !== 0 && !await confirmBox(L(`2 回目で確かめていない部分が ${once} 個あります。\n通信の誤りは Intel HEX のチェックサムで調べてありますが、念のため 2 回吸い出して一致を見るとより確かです。\n\nこのまま作りますか？`,
    `${once} parts have not been checked by a second dump.\nThe Intel HEX checksums have caught the errors of the line, but dumping twice and comparing is surer.\n\nMake the ROM file now?`))) return;
  const hasBase = s.best(BASE) !== undefined;
  try {
    const rom = s.buildRom(hasBase);
    download(s.model.romFile, rom);
    log(L(`${s.model.romFile} を作りました（${n0(rom.length)} バイト = ${hasBase ? "base 64 + " : ""}${s.pageCount} 頁 × 16KB、CRC32 ${hex8(crc32(rom))}）`,
      `Made ${s.model.romFile} (${n0(rom.length)} bytes = ${hasBase ? "base 64 + " : ""}${s.pageCount} pages × 16 KB, CRC32 ${hex8(crc32(rom))})`));
    await notice(L(`ROM ファイル ${s.model.romFile} を作りました（ダウンロードのフォルダ）。\n\n${n0(rom.length)} バイト`, `Made the ROM file ${s.model.romFile} (in the downloads folder).\n\n${n0(rom.length)} bytes`)
      + (hasBase ? "" : L("\n（base がないので頁だけです。エミュレータはそれでも動きます）", "\n(No base, so the pages only. The emulator runs with it all the same)")));
  } catch (e) { await notice((e as Error).message); }   // a page became undecided meanwhile
}

async function exportG800(): Promise<void> {
  const s = session;
  if (!s) return;
  const missing = s.missing();
  if (missing.length !== 0) { await notice(L("まだ書き出せません。\n", "It cannot be written yet.\n") + missing[0]); return; }
  let files: [string, string][];
  try { files = s.exportG800(); } catch (e) { await notice((e as Error).message); return; }
  const picker = (window as unknown as { showDirectoryPicker?: (o: object) => Promise<FileSystemDirectoryHandle> }).showDirectoryPicker;
  try {
    if (picker) {
      const dir = await picker({ id: "g800", mode: "readwrite" });
      for (const [name, text] of files) {
        const w = await (await dir.getFileHandle(name, { create: true })).createWritable();
        await w.write(text); await w.close();
      }
      log(L(`${dir.name} に ${files.map(f => f[0]).join("、")} を書き出しました`, `Wrote ${files.map(f => f[0]).join(", ")} to ${dir.name}`));
    } else {
      for (const [name, text] of files) download(name, text, "text/plain");
      log(L(`${files.map(f => f[0]).join("、")} をダウンロードしました`, `Downloaded ${files.map(f => f[0]).join(", ")}`));
    }
  } catch (e) { if ((e as DOMException).name !== "AbortError") await notice((e as Error).message); }
}

/** Starts the model afresh. The Windows app moves the files to the recycle bin; here they are first downloaded as one file that can be imported again. */
async function clearReceived(): Promise<void> {
  const s = session;
  if (!s) return;
  if (serial) { await notice(L("接続している間は消せません。［切断］してからにしてください。", "It cannot be cleared while connected. Disconnect first.")); return; }
  const kept = await keptFor(s.model.id);
  if (kept.length === 0) { await notice(L("消すものはありません。", "There is nothing to clear.")); return; }
  if (!await confirmBox(L(`${s.model.id} の受け取ったもの（${kept.length} 個）を消して、最初からやり直します。\n\n消す前に、全部を 1 つのファイル（${s.model.id}-received.txt）に保存します（保存しなければ消しません）。間違えたときは［ファイルから読み込む］で戻せます。作った ROM ファイルは消しません。\n消しますか？`,
    `This clears what came for the ${s.model.id} (${kept.length} parts) and starts afresh.\n\nAll of it is first saved as one file (${s.model.id}-received.txt), and nothing is cleared unless it is saved; [Import from files] brings it back. The ROM files made are not touched.\nClear it?`), L("消す", "Clear"), L("やめる", "Cancel"))) return;
  const name = `${s.model.id}-received.txt`, text = kept.map(k => k.raw).join("");
  // Clear only after the backup is written: a download cannot tell whether the user cancelled its Save As.
  const savePicker = (window as unknown as { showSaveFilePicker?: (o: object) => Promise<FileSystemFileHandle> }).showSaveFilePicker;
  if (savePicker) {
    try {
      const w = await (await savePicker({ suggestedName: name, id: "received" })).createWritable();
      await w.write(text); await w.close();
    } catch (e) {
      log((e as DOMException).name === "AbortError" ? L("消すのをやめました（予備のファイルを保存しなかったため）", "Not cleared (the backup file was not saved)")
        : L(`予備のファイルを保存できないので、消しませんでした: ${(e as Error).message}`, `Not cleared, as the backup file could not be saved: ${(e as Error).message}`));
      return;
    }
  } else download(name, text, "text/plain");
  try {
    await forget(s.model.id);
    log(L(`${s.model.id} の受け取ったもの ${kept.length} 個を消しました（${s.model.id}-received.txt に残してあります）`, `Cleared ${kept.length} parts of the ${s.model.id} (kept in ${s.model.id}-received.txt)`));
  } catch (e) { log(L("消せませんでした: ", "Could not clear: ") + (e as Error).message); }
  sentPages = undefined;
  await openSession();
}

/** Puts a ROM split as g800 keeps it into one ROM file (apart from what came: it needs no model). */
async function joinFiles(files: File[]): Promise<void> {
  if (files.length === 0) return;
  let joined: ReturnType<typeof joinRom>;
  try { joined = joinRom(new Map(await Promise.all(files.map(async f => [f.name, new Uint8Array(await f.arrayBuffer())] as const)))); }
  catch (e) {
    log(L("× まとめられません: ", "× Cannot join: ") + (e as Error).message);
    await notice(L("まとめられません。\n\n", "It cannot be joined.\n\n") + (e as Error).message);
    return;
  }
  const { rom, pages, hasBase, ignored } = joined;
  const what = L(`${pages} 頁${hasBase ? "と base" : "（base なし）"}、${n0(rom.length)} バイト、CRC32 ${hex8(crc32(rom))}`, `${pages} pages${hasBase ? " and the base" : " (no base)"}, ${n0(rom.length)} bytes, CRC32 ${hex8(crc32(rom))}`);
  if (!KNOWN_PAGE_COUNTS.includes(pages) && !await confirmBox(L(`${pages} 頁です。どの機種の頁数（${KNOWN_PAGE_COUNTS.join("・")}）とも違います。頁が抜けていたり、余分に吸い出した頁がないか確かめてください。\n\nこのまままとめますか？`,
    `It has ${pages} pages, the page count of no model (${KNOWN_PAGE_COUNTS.join(", ")}). Check that no page is missing or dumped beyond the last.\n\nJoin it all the same?`))) return;
  download("joined.rom", rom);
  log(L(`joined.rom を作りました（${what}）`, `Made joined.rom (${what})`) + (ignored.length !== 0 ? L(`。使わなかったファイル: ${ignored.join("、")}`, `. Not used: ${ignored.join(", ")}`) : ""));
  await notice(L(`ROM ファイル joined.rom を作りました（ダウンロードのフォルダ）。\n\n${what}`, `Made the ROM file joined.rom (in the downloads folder).\n\n${what}`));
}

// ---- display ----
function updateAll(): void {
  const open = serial !== undefined;
  connect.textContent = open ? L("切断", "Disconnect") : L("接続", "Connect");
  connect.classList.toggle("primary", !open);
  showStatus(open, open ? L("接続中", "Connected") + (serial!.name ? ` · ${serial!.name}` : "") : L("未接続", "Not connected"));
  connect.disabled = sending || !serialSupported();
  baudBox.disabled = flowBox.disabled = open;
  // What comes from the port goes in as pages of the chosen model: keep them while connected.
  modelBox.disabled = pagesBox.disabled = open;
  sendHelper.disabled = !open || sending;
  importButton.disabled = buildRomButton.disabled = exportButton.disabled = showList.disabled = session === undefined;
  clearButton.disabled = session === undefined || open;
  updateList();
  updateNext();
  updateGuide();
}

function updateList(): void {
  const s = session;
  units.replaceChildren();
  $("tally").textContent = "";
  $("meter").style.width = "0";
  if (!s) return;
  const required = [...s.requiredUnits()];
  const done = required.filter(u => s.best(u)).length;
  $("tally").textContent = L(`${done} / ${required.length}`, `${done} of ${required.length}`) + (s.best(BASE) ? " + base" : "");
  $("meter").style.width = `${Math.round(done * 100 / Math.max(1, required.length))}%`;
  const all: Unit[] = [...s.requiredUnits(), ...s.extraPages().flatMap(p => [...Array(s.model.chunksPerPage).keys()].map(c => ({ page: p, chunk: c }))), BASE];
  for (const u of all) {
    const state = s.state(u), best = s.best(u);
    let text = state === "missing" ? L("まだ", "not yet") : state === "once" ? L("受信 1 回", "once") : state === "verified" ? L("2 回一致", "matched twice")
      : best ? L("不一致（多いほう）", "differ (the more)") : L("不一致（決まらない）", "differ (undecided)");
    if (!isBase(u) && u.page >= s.pageCount) text += L("・頁数の外", ", beyond the page count");
    const row = document.createElement("tr");
    row.className = state;
    for (const [value, cls] of [[s.describe(u), ""], [text, "badge"], [String(s.count(u)), "num"], [best ? hex8(crc32(best.data)) : "", "mono"]]) {
      const td = document.createElement("td");
      if (cls === "badge") { const b = document.createElement("span"); b.className = `badge ${state}`; b.textContent = value; td.append(b); }
      else { td.textContent = value; td.className = cls; }
      row.append(td);
    }
    units.append(row);
  }
}

function updateNext(): void {
  const s = session, m = model();
  if (!s) { next.textContent = L("機種を選んでください", "Choose the model"); return; }
  if (!serial) { next.textContent = L("［接続］を押してポートを選んでください（左の手順で本体の準備をします）", "Press [Connect] and choose the port (the steps on the left get the machine ready)"); return; }
  if (autoMode.checked) {
    if (sentPages) {
      const what = sentPages.length === 0 ? L("base だけ", "the base only") : L(`${sentPages.length} 頁`, `${sentPages.length} pages`);
      next.textContent = receivedParts === 0
        ? L(`本体に ${expectedInfo} と出たのを確かめて、${RUN_COMMAND} ↵\nあとは待つだけです（${what}、約 ${mins(sentParts)} 分）`, `Check that the machine shows ${expectedInfo}, then ${RUN_COMMAND} ↵\nThen just wait (${what}, about ${mins(sentParts)} minutes)`)
        : L(`受信中です。そのまま待ってください（${receivedParts} / ${sentParts}）\n止めるときは本体の BREAK を押し続けます`, `Receiving. Please wait (${receivedParts} of ${sentParts})\nTo stop, hold BREAK on the machine`);
      return;
    }
    const list = autoList();
    const all = s.missing().length === 0 && s.state(BASE) !== "missing";
    const what = list.length === 0 ? L("base だけ", "the base only") : L(`${list.length} 頁`, `${list.length} pages`);
    next.textContent = all
      ? L(`すべてそろいました。［ROM ファイルを作る］を押してください。\nもう一度送って照合するなら: R ↵ →［補助プログラムを送る］→ ${RUN_COMMAND} ↵`, `All is here. Press [Make the ROM file].\nTo send again and compare: R ↵ → [Send the helper] → ${RUN_COMMAND} ↵`)
      : L(`本体で  MON ↵  ${AUTO_USER_COMMAND} ↵  R ↵  と打ち、\n［補助プログラムを送る］を押してから  ${RUN_COMMAND} ↵（${what}、約 ${mins(list.length * m.chunksPerPage + 1)} 分）`,
        `On the machine type  MON ↵  ${AUTO_USER_COMMAND} ↵  R ↵,\npress [Send the helper], then  ${RUN_COMMAND} ↵  (${what}, about ${mins(list.length * m.chunksPerPage + 1)} minutes)`);
    return;
  }
  const u = s.nextMissing();
  if (!u) { next.textContent = L("すべてそろいました。［ROM ファイルを作る］を押してください。\n同じ手順をくり返すと、2 回目の一致を確かめられます", "All is here. Press [Make the ROM file].\nDoing the steps again checks each part a second time"); return; }
  if (isBase(u)) { next.textContent = L(`最後に base を受け取ります。\n本体で  ${BASE_COMMAND} ↵`, `Last, the base.\nOn the machine:  ${BASE_COMMAND} ↵`); return; }
  const hl = m.chunksPerPage === 1 ? "" : ` → HL=${hex4(0xC000 + u.chunk * m.chunkSize)} ↵`;
  next.textContent = L(`次は ${s.describe(u)}　本体で:\n${RUN_COMMAND} ↵ → A=${hex2(u.page)} ↵${hl} → ${m.dumpCommand} ↵\n（A= の表示が違うときは ${hex2(u.page)} を打ってから ↵）`,
    `Next: ${s.describe(u)}. On the machine:\n${RUN_COMMAND} ↵ → A=${hex2(u.page)} ↵${hl} → ${m.dumpCommand} ↵\n(When A= shows another value, type ${hex2(u.page)} before ↵)`);
}

function updateGuide(): void {
  const m = model(), bps = String(baud());
  const flowName = flowBox.selectedIndex === 0 ? "RS/CS" : "none";
  const common = [
    L("■ 準備", "■ Getting ready"),
    L("1. 11 ピンと PC を USB シリアルのケーブルでつなぎ、上の［接続］でポートを選ぶ", "1. Connect the 11-pin port to the PC with a USB serial cable, and choose the port with [Connect] above"),
    L(`2. 本体: TEXT → S（Sio）→ F（Format）で baud rate ${bps}、data bit 8、stop bit 1、parity none、flow ${flowName} にする（1 回だけ）`,
      `2. Machine: TEXT → S (Sio) → F (Format): baud rate ${bps}, data bit 8, stop bit 1, parity none, flow ${flowName} (once)`),
  ];
  const trouble = [
    "",
    L("■ うまくいかないとき", "■ When it does not work"),
    L("・送り始めないとき: 本体と PC の速さ・フロー制御をそろえる。本体はフロー制御の設定にかかわらず CTS を待って送るので、ケーブルが RTS/CTS をつないでいるかを確かめる",
      "・When nothing comes: set the same speed and flow control on both. The machine waits for CTS before it sends whatever its flow setting, so check that the cable connects RTS/CTS"),
    L("・止めるときは、本体で * が出るまで BREAK を押し続けます", "・To stop, hold BREAK on the machine until * shows"),
    L("・受け取ったものはこのブラウザーに残り、次に開くと続きからできます", "・What came is kept in this browser; open the page again to go on"),
  ];
  if (autoMode.checked) {
    const all = (session?.pageCount ?? Math.max(1, m.pages)) * m.chunksPerPage + 1;
    renderSteps(guide, [
      ...common,
      L(`3. BASIC の RUN モードで MON ↵ → ${AUTO_USER_COMMAND} ↵ → R ↵`, `3. In BASIC's RUN mode: MON ↵ → ${AUTO_USER_COMMAND} ↵ → R ↵`),
      L("4. PC で［補助プログラムを送る（R）］を押す（本体に INFO:0100-… と出れば入っています。黄色い欄に正しい範囲が出ます）", "4. On the PC press [Send the helper (R)] (it is in when the machine shows INFO:0100-…; the yellow box shows the right range)"),
      "",
      L("■ 吸い出し", "■ Dumping"),
      L(`5. 本体で ${RUN_COMMAND} ↵。あとは待つだけです。全部の頁と base（0000h〜003Fh）を順に送ります`, `5. On the machine ${RUN_COMMAND} ↵. Then just wait: it sends every page and the base (0000h-003Fh)`),
      L(`   全部で約 ${mins(all)} 分（${bps} bps）${twice.checked ? "。2 回送るのでその 2 倍" : ""}`, `   About ${mins(all)} minutes in all (${bps} bps)${twice.checked ? ", twice that as it sends two times" : ""}`),
      L("6. 終わったら［ROM ファイルを作る］", "6. When it is done, [Make the ROM file]"),
      "",
      L("■ 誤りが出たとき", "■ On an error"),
      L(`・R ↵ →［補助プログラムを送る］→ ${RUN_COMMAND} ↵ をくり返すと、足りない頁だけを送ります`, `・R ↵ → [Send the helper] → ${RUN_COMMAND} ↵ again sends only the pages missing`),
      L("・PC は 1 行ごとのチェックサムと、各頁の前に付く頁の番号で、受け取ったものを確かめます", "・The PC checks what comes by the checksum of each line and the page number sent before each page"),
      L("・補助プログラムは RAM を 0100h〜0400h だけ使い、頁を写さずに ROM から直接送ります", "・The helper uses only the RAM at 0100h-0400h and sends straight from the ROM without copying"),
      ...trouble,
    ]);
  } else {
    const hl = m.chunksPerPage === 1 ? "" : L(" → HL= に C000 / D000 / E000 / F000 → ↵", " → C000 / D000 / E000 / F000 at HL= → ↵");
    renderSteps(guide, [
      ...common,
      L(`3. 大事なプログラムやデータは先に退避しておく。${m.userCommand} で RAM を使います`, `3. Save important programs and data first: ${m.userCommand} uses the RAM`),
      L(`4. BASIC の RUN モードで MON ↵ → ${m.userCommand} ↵`, `4. In BASIC's RUN mode: MON ↵ → ${m.userCommand} ↵`),
      L("5. 補助プログラムを入れる（どちらか）", "5. Put the helper in (either way)"),
      L("   ・R ↵ と打ってから［補助プログラムを送る（R）］", "   ・Type R ↵, then [Send the helper (R)]"),
      L("   ・［打ち込み用の一覧］を見て S0100 ↵ から打ち込む", "   ・Type it in from S0100 ↵, reading [Typing list]"),
      "",
      L("■ 吸い出し（頁ごとにくり返す。上の黄色い欄に次の操作が出ます）", "■ Dumping (for each page; the yellow box above shows what to do next)"),
      L(`6. ${RUN_COMMAND} ↵ → A= に頁の番号（ふつうは表示のまま）→ ↵${hl}`, `6. ${RUN_COMMAND} ↵ → the page number at A= (usually as shown) → ↵${hl}`),
      L(`7. ${m.dumpCommand} ↵ で送る。PC が受け取って頁を確かめ、保存します`, `7. Send it with ${m.dumpCommand} ↵. The PC receives it, checks the page and keeps it`),
      L("   補助プログラムは、写した頁の番号をデータの前に付けて送るので、順番を間違えても大丈夫です", "   The helper sends the page number before the data, so the order does not matter"),
      L(`8. 最後に ${BASE_COMMAND} ↵ で base（0000h〜003Fh）を送る`, `8. Last, send the base (0000h-003Fh) with ${BASE_COMMAND} ↵`),
      L("9. そろったら［ROM ファイルを作る］", "9. When all is here, [Make the ROM file]"),
      "",
      L("■ 誤りが出たとき", "■ On an error"),
      L(`・A= にその頁の番号を打って、もう一度 ${RUN_COMMAND} と W をやり直します`, `・Type that page's number at A= and do ${RUN_COMMAND} and W again`),
      L(`・1 頁（${m.chunkSize / 1024}KB）を ${bps} bps で送ると約 ${minutes(1).toFixed(1)} 分かかります`, `・One part (${m.chunkSize / 1024} KB) takes about ${minutes(1).toFixed(1)} minutes at ${bps} bps`),
      ...trouble,
    ]);
  }
}

function setLanguage(english?: boolean): void {
  applyLanguage(LANGUAGE, english);
  $("ja").setAttribute("aria-pressed", String(!/^en/.test(document.documentElement.lang)));
  $("en").setAttribute("aria-pressed", String(/^en/.test(document.documentElement.lang)));
  fillLists();
  showPagesNote();
  updateAll();
}

// ---- start ----
initLanguage(LANGUAGE);
fillLists();
loadSettings();
setLanguage();
$("unsupported").hidden = serialSupported();
$("ja").onclick = () => setLanguage(false);
$("en").onclick = () => setLanguage(true);
modelBox.onchange = modelChanged;
pagesBox.onchange = () => { if (!loading) void openSession(); };
baudBox.onchange = flowBox.onchange = () => { saveSettings(); updateGuide(); updateNext(); };
autoMode.onchange = manualMode.onchange = () => { sentPages = undefined; saveSettings(); updateAll(); };
twice.onchange = () => { saveSettings(); updateAll(); };
connect.onclick = () => void toggleConnection();
sendHelper.onclick = () => void sendHelperNow();
showList.onclick = () => void showTypingList();
importButton.onclick = () => importFile.click();
importFile.onchange = () => { void importFiles([...importFile.files ?? []]); importFile.value = ""; };
buildRomButton.onclick = () => void buildRom();
$("join").onclick = () => $<HTMLInputElement>("joinFiles").click();
$<HTMLInputElement>("joinFiles").onchange = e => { const input = e.target as HTMLInputElement; void joinFiles([...input.files ?? []]); input.value = ""; };
exportButton.onclick = () => void exportG800();
clearButton.onclick = () => void clearReceived();
onDrop(files => void importFiles(files));
addEventListener("beforeunload", () => { void serial?.close(); });
setInterval(tick, 500);
void openSession();

// For tests/e2e_test.py (as --shot of the Windows app): with ?test, a port that keeps what is written and takes text as if it came.
if (new URLSearchParams(location.search).has("test")) {
  const written: number[] = [];
  Object.assign(window, { g850test: {
    written,
    connect: () => { serial = { name: "test", write: async (d: Uint8Array) => { written.push(...d); }, close: async () => undefined } as unknown as SerialLink; updateAll(); },
    feed: (text: string) => { lastData = Date.now(); receiver.feed(text); },
    next: () => next.textContent,
    log: () => logBox.value,
  } });
}
