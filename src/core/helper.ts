// Port of pc-g850_tools/RomDump/src/G850RomDump.Core/HelperProgram.cs (2026-12-22). The two sources are the same text;
// change them there first (they were tried on the machine) and copy them here.
import { assemble, AsmResult } from "../asm/assembler";
import { L } from "../l10n";
import { Block, formatHex, hex2, hex4 } from "./intelHex";
import { PocketModel } from "./model";

export const ORIGIN = 0x0100;
/** The first byte of the tag. */
export const TAG_MARK = 0x52;
/** The fourth byte of the tag is page ^ high byte of the address ^ this. */
export const TAG_CHECK = 0x5a;
/** The most pages one run of the automatic helper may list. */
export const MAX_AUTO_PAGES = 128;
/** The first line the automatic helper sends: this, then its list of pages in hex ("#ROMDUMP 13 14 15"). */
export const AUTO_ID_PREFIX = "#ROMDUMP";
/** The line the automatic helper sends instead when it finds itself broken (R did not load all of it). */
export const NG_LINE = "#ROMDUMP NG";

/**
 * The machine code that runs on the pocket computer. Each run (G100) asks for the page with the ROM's A=xx prompt
 * (and on the 8 KiB models for the address with HL=xxxx), copies that part of the ROM to RAM, writes a tag in front
 * of it, and moves on to the next part. The monitor's W command then sends the tag and the copy as Intel HEX.
 */
export function helperSource(model: PocketModel): string {
  const ask = model.smallRam ? `        LD HL,(SRC)
        CALL HLOUT          ; shows HL=xxxx; the typed value comes back in HL
        LD A,H
        AND 0F0H            ; C000h, D000h, E000h or F000h
        OR 0C0H
        LD (SRC+1),A
` : "";
  return `; RomDump helper for ${model.id}
; Copies part of a ROM page (C000h-FFFFh) to RAM so that the monitor can send it with W.
PORT    EQU 0${hex2(model.bankPort)}H       ; ROM page port
KEEP    EQU 0${hex2(model.keepBits)}H       ; bits of the old port value kept
BMASK   EQU 0${hex2(model.bankMask)}H       ; bits of the page number
BUF     EQU 0${hex4(model.buffer)}H
SIZE    EQU 0${hex4(model.chunkSize)}H
TAG     EQU BUF-4
AOUT    EQU 0BD09H          ; shows A=xx; the typed value comes back in A
HLOUT   EQU 0BD0FH
        ORG 0${hex4(ORIGIN)}H
START:  LD A,(BANK)
        CALL AOUT
        LD (BANK),A
${ask}        LD HL,TAG           ; tag: 52h, page, high byte of the address, check
        LD (HL),0${hex2(TAG_MARK)}H
        INC HL
        LD A,(BANK)
        LD (HL),A
        INC HL
        LD A,(SRC+1)
        LD (HL),A
        INC HL
        LD B,A
        LD A,(BANK)
        XOR B
        XOR 0${hex2(TAG_CHECK)}H
        LD (HL),A
        LD A,(BANK)
        AND BMASK           ; only the page bits of the port
        LD B,A
        DI
        IN A,(PORT)
        PUSH AF
        AND KEEP
        OR B
        OUT (PORT),A
        LD HL,(SRC)
        LD DE,BUF
        LD BC,SIZE
        LDIR
        POP AF
        OUT (PORT),A
        EI
        LD A,(SRC+1)        ; next part, and after F000h the next page
        ADD A,0${hex2(model.chunkSize >> 8)}H
        JR NC,SAME
        LD HL,BANK
        INC (HL)
        LD A,0C0H
SAME:   LD (SRC+1),A
        RET
BANK:   DB 0
SRC:    DW 0C000H
`;
}

/**
 * The automatic helper. One run (G100) sends every page in the list, part by part with the tag in front, as Intel
 * HEX in the same form as the monitor's W of the manual helper, and then the 64 bytes at 0000h, with no more typing.
 * It does not copy: with interrupts off it shows the page at C000h and sends from there with the ROM's own SIO
 * routines (BCE8h open, BFAFh one character, BCEBh close). BREAK stops it.
 */
export function autoSource(model: PocketModel, pages: readonly number[]): string {
  if (pages.length > MAX_AUTO_PAGES) throw new RangeError(L(`一度に送れるのは ${MAX_AUTO_PAGES} 頁までです`, `One run sends at most ${MAX_AUTO_PAGES} pages`));
  if (pages.some(p => p < 0 || p >= model.maxPages)) throw new RangeError(L(`${model.id} の頁は 00〜${hex2(model.maxPages - 1)} です`, `The pages of the ${model.id} are 00-${hex2(model.maxPages - 1)}`));
  const list = [...pages.map(p => `0${hex2(p)}H`), "0FFH"].join(",");
  return `; RomDump automatic helper for ${model.id}
; Sends the listed ROM pages (and the RAM at 0000h-003Fh) as Intel HEX, like the monitor's W.
PORT    EQU 0${hex2(model.bankPort)}H        ; ROM page port
KEEP    EQU 0${hex2(model.keepBits)}H        ; bits of the old port value kept
BMASK   EQU 0${hex2(model.bankMask)}H        ; bits of the page number
BUF     EQU 0${hex4(model.buffer)}H        ; the addresses written in the records
SIZE    EQU 0${hex4(model.chunkSize)}H
TAG     EQU BUF-4
SIOOPEN EQU 0BCE8H          ; the same calls as the monitor's W
SIOCLOS EQU 0BCEBH
SIOPUTB EQU 0BFAFH          ; sends A, keeps BC, DE and HL; carry = BREAK
        ORG 0${hex4(ORIGIN)}H
; Checks itself first: when R stopped half way, the rest is not what was sent. SUMV is the sum of the
; bytes from BODY to the end, given by the PC when it assembles (a second pass).
START:  CALL SIOOPEN
        LD HL,BODY
        LD BC,ENDP-BODY
        LD DE,0
CSUM:   LD A,E
        ADD A,(HL)
        LD E,A
        JR NC,CSUM1
        INC D
CSUM1:  INC HL
        DEC BC
        LD A,B
        OR C
        JR NZ,CSUM
        LD HL,SUMV
        OR A
        SBC HL,DE
        JR Z,BODY
        LD HL,NGMSG         ; tell the PC and stop
NG1:    LD A,(HL)
        OR A
        JR Z,NG2
        CALL SIOPUTB
        JR C,NG2
        INC HL
        JR NG1
NG2:    CALL SIOCLOS
        RET
NGMSG:  DB "${NG_LINE}",0DH,0AH,1AH,0

BODY:   LD (SAVESP),SP
        IN A,(PORT)
        LD (ORIG),A
        LD HL,IDMSG         ; first a line with the list: #ROMDUMP 13 14 15
        CALL PSTR
        LD HL,LIST
IDL:    LD A,(HL)
        CP 0FFH
        JR Z,IDE
        LD A,' '
        CALL PUT
        LD A,(HL)
        CALL HEX
        INC HL
        JR IDL
IDE:    CALL CRLF
        LD HL,LIST
NEXTP:  LD A,(HL)           ; next page in the list, FFh = end
        CP 0FFH
        JR Z,BASE
        INC HL
        LD (LISTP),HL
        LD (PAGE),A
        LD HL,0C000H
        LD (SRC),HL
PART:   LD HL,TAGB         ; tag: 52h, page, high byte of the address, check
        LD (HL),0${hex2(TAG_MARK)}H
        INC HL
        LD A,(PAGE)
        LD (HL),A
        INC HL
        LD A,(SRC+1)
        LD (HL),A
        INC HL
        LD B,A
        LD A,(PAGE)
        XOR B
        XOR 0${hex2(TAG_CHECK)}H
        LD (HL),A
        LD HL,TAG
        LD (RADR),HL
        LD HL,TAGB
        LD DE,4
        CALL SEND
        LD A,(PAGE)         ; show the page at C000h and send from there
        AND BMASK           ; only the page bits of the port
        LD B,A
        LD A,(ORIG)
        AND KEEP
        OR B
        DI
        OUT (PORT),A
        LD HL,BUF
        LD (RADR),HL
        LD HL,(SRC)
        LD DE,SIZE
        CALL SEND
        CALL BACK
        CALL ENDREC
        LD A,(SRC+1)        ; next part of the page
        ADD A,0${hex2(model.chunkSize >> 8)}H
        LD (SRC+1),A
        JR NC,PART
        LD HL,(LISTP)
        JR NEXTP
BASE:   LD A,1              ; always the base (kept so that the bytes stay those tried on the machine)
        OR A
        JR Z,DONE
        LD HL,0             ; the RAM at 0000h-003Fh (g800's base.txt)
        LD (RADR),HL
        LD DE,40H
        CALL SEND
        CALL ENDREC
DONE:   LD A,1AH            ; end of file
        CALL PUT
STOP:   CALL BACK
        CALL SIOCLOS
        RET
BACK:   LD A,(ORIG)         ; the page the monitor had, interrupts on
        OUT (PORT),A
        EI
        RET

; Sends DE bytes from HL as data records of up to 16 bytes, with the addresses from RADR.
SEND:   LD A,D
        OR E
        RET Z
        LD B,16
        LD A,D
        OR A
        JR NZ,FULL
        LD A,E
        CP 16
        JR NC,FULL
        LD B,A
FULL:   LD A,E
        SUB B
        LD E,A
        JR NC,NOBOR
        DEC D
NOBOR:  LD A,':'
        CALL PUT
        LD C,0              ; checksum
        LD A,B
        CALL HEXS
        LD A,(RADR+1)
        CALL HEXS
        LD A,(RADR)
        CALL HEXS
        LD A,(RADR)         ; next record address (SIOPUTB leaves A = 0)
        ADD A,B
        LD (RADR),A
        JR NC,NOCAR
        LD A,(RADR+1)
        INC A
        LD (RADR+1),A
NOCAR:  XOR A
        CALL HEXS
DATA:   LD A,(HL)
        CALL HEXS
        INC HL
        DJNZ DATA
        XOR A
        SUB C
        CALL HEX
        CALL CRLF
        JR SEND
ENDREC: LD HL,EOFREC        ; :00000001FF
        CALL PSTR
        JR CRLF
PSTR:   LD A,(HL)           ; sends the string at HL up to 00h
        OR A
        RET Z
        CALL PUT
        INC HL
        JR PSTR
CRLF:   LD A,0DH
        CALL PUT
        LD A,0AH
PUT:    CALL SIOPUTB
        RET NC
        LD SP,(SAVESP)      ; BREAK: back to the monitor
        JP STOP
HEXS:   PUSH AF             ; A as two hex digits, added to the checksum in C
        ADD A,C
        LD C,A
        POP AF
HEX:    PUSH AF
        RRCA
        RRCA
        RRCA
        RRCA
        CALL NIB
        POP AF
NIB:    AND 0FH
        ADD A,90H
        DAA
        ADC A,40H
        DAA
        JR PUT

EOFREC: DB ":00000001FF",0
IDMSG:  DB "${AUTO_ID_PREFIX}",0
LIST:   DB ${list}
ENDP:                       ; the check covers BODY up to here; the work below changes while it runs
SAVESP: DW 0
LISTP:  DW 0
RADR:   DW 0
ORIG:   DB 0
PAGE:   DB 0
SRC:    DW 0C000H
TAGB:   DS 4
`;
}

function check(result: AsmResult): AsmResult {
  const error = result.issues.find(i => i.severity === "error");
  if (error) throw new Error(`helper: ${error.message} (line ${error.range.line + 1})`);
  return result;
}

/** The bytes as blocks, as G850Assembler's Blocks(): the listed bytes, those next to each other joined. */
export function blocks(result: AsmResult): Block[] {
  const out: [number, number[]][] = [];
  for (const line of [...result.listing].filter(x => x.data.length !== 0).sort((a, b) => a.address - b.address)) {
    const last = out.at(-1);
    if (last && last[0] + last[1].length === line.address) last[1].push(...line.data);
    else out.push([line.address, [...line.data]]);
  }
  return out.map(([a, d]) => [a, Uint8Array.from(d)] as const);
}

/** The bytes from ORIGIN to the end, as the monitor's S command types them. */
export const binaryOf = (result: AsmResult): Uint8Array => result.binary.slice(ORIGIN - result.origin);

export const assembleManual = (model: PocketModel): AsmResult => check(assemble(helperSource(model)));

/** Assembles the automatic helper twice: the second time with the sum of its checked part (SUMV). */
export function assembleAuto(model: PocketModel, pages: readonly number[]): AsmResult {
  const source = autoSource(model, pages);
  const pass = (sum: number) => check(assemble(source, { origin: ORIGIN, defines: { SUMV: sum } }));
  const first = pass(0);
  const at = (name: string) => Number(first.symbols.get(name)!) - first.origin;
  return pass(first.binary.slice(at("BODY"), at("ENDP")).reduce((s, b) => s + b, 0) & 0xffff);
}

/** The helper as Intel HEX, for the monitor's R command. */
export const manualHex = (model: PocketModel): string => formatHex(blocks(assembleManual(model)));
export const autoHex = (model: PocketModel, pages: readonly number[]): string => formatHex(blocks(assembleAuto(model, pages)));

/** Reads the first line of the automatic helper: the pages it is about to send, or undefined when it is not that line. */
export function readIdLine(line: string): number[] | undefined {
  const text = line.trim();
  if (!text.startsWith(AUTO_ID_PREFIX) || text === NG_LINE) return undefined;
  const pages: number[] = [];
  for (const item of text.slice(AUTO_ID_PREFIX.length).split(" ").filter(s => s.length !== 0)) {
    if (!/^[0-9A-Fa-f]+$/.test(item)) return undefined;
    pages.push(parseInt(item, 16));
  }
  return pages;
}

/**
 * The bytes as lines for typing with the monitor's S command, 16 to a line like the D command, with the sum D shows
 * in brackets (the last line's sum counts only the bytes of the helper).
 */
export function typingList(binary: Uint8Array): string {
  const lines: string[] = [];
  for (let i = 0; i < binary.length; i += 16) {
    const row = [...binary.slice(i, i + 16)];
    const sum = row.reduce((s, b) => s + b, 0) & 0xff;
    const bytes = row.slice(0, 8).map(hex2).join(" ") + (row.length > 8 ? "  " + row.slice(8).map(hex2).join(" ") : "");
    lines.push(`${hex4(ORIGIN + i)}: ${bytes.padEnd(48)}  (${hex2(sum)})`);
  }
  return lines.join("\n");
}

/** The tag the helper writes for this page and address. */
export const makeTag = (page: number, sourceHigh: number): Uint8Array => Uint8Array.of(TAG_MARK, page, sourceHigh, (page ^ sourceHigh ^ TAG_CHECK) & 0xff);

/** Reads a tag; undefined when the bytes are not one. */
export function readTag(tag: Uint8Array): { page: number; sourceHigh: number } | undefined {
  const page = tag[1], sourceHigh = tag[2];
  return tag[0] === TAG_MARK && tag[3] === ((page ^ sourceHigh ^ TAG_CHECK) & 0xff) ? { page, sourceHigh } : undefined;
}
