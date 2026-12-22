// Port of pc-g850_tools/RomDump/src/G850RomDump.Core/PocketModel.cs and RomImage.cs (2026-12-22).
import { hex4 } from "./intelHex";

export const PAGE_SIZE = 0x4000;
/** The RAM image at 0000h-003Fh that g800 keeps as base.txt. The emulator takes it in front of the pages. */
export const BASE_SIZE = 0x40;

/** A pocket computer the dump works on. */
export class PocketModel {
  /**
   * @param id A name that does not change with the language (kept in the settings and the stored pages).
   * @param bankPort The I/O port that picks the ROM page shown at C000h (69h on the PC-G850 series, 19h on the others).
   * @param pages The number of 16 KiB ROM pages, or 0 when it is not known.
   * @param smallRam True for the 8 KiB RAM models: the helper copies 4 KiB at a time to 0200h.
   * @param romFile The name suggested for the ROM image.
   */
  constructor(readonly id: string, readonly ja: string, readonly en: string, readonly bankPort: number, readonly pages: number, readonly smallRam: boolean, readonly romFile: string) {}

  /** Where the helper copies the ROM: 1000h (16 KiB) or 0200h (4 KiB) on the 8 KiB models. */
  get buffer(): number { return this.smallRam ? 0x0200 : 0x1000; }
  /** The bytes copied by one run of the helper. */
  get chunkSize(): number { return this.smallRam ? 0x1000 : 0x4000; }
  get chunksPerPage(): number { return PAGE_SIZE / this.chunkSize; }
  /** The four bytes before the buffer that say which page (and which 4 KiB) the buffer holds. */
  get tag(): number { return this.buffer - 4; }
  /** Port 19h has 4 bits for the page (bits 4-6 are the EX bank, which also changes 8000h-BFFFh where the ROM's SIO routines are); port 69h the whole byte. */
  get maxPages(): number { return this.bankPort === 0x19 ? 16 : 64; }
  get bankMask(): number { return this.bankPort === 0x19 ? 0x0f : 0xff; }
  /** The bits of the old port value kept while the page is switched (the EX ROM bank on port 19h). */
  get keepBits(): number { return this.bankPort === 0x19 ? 0xf0 : 0x00; }
  /** On the PC-G850 series the monitor's R waits for the end-of-file code after the end record; the others leave it unread. */
  get monitorReadTakesEndOfFile(): boolean { return this.bankPort === 0x69; }
  get userCommand(): string { return this.smallRam ? "USER1200" : "USER5000"; }
  get dumpCommand(): string { return `W${hex4(this.tag)},${hex4(this.buffer + this.chunkSize - 1)}`; }
}

/** The models in the list. Page counts are from the references in G850RomDump's README; 0 means not checked. */
export const MODELS: readonly PocketModel[] = [
  new PocketModel("PC-G850VS", "PC-G850VS", "PC-G850VS", 0x69, 22, false, "PC-G850VS.ROM"),
  new PocketModel("PC-G850V", "PC-G850V", "PC-G850V", 0x69, 22, false, "PC-G850V.ROM"),
  new PocketModel("PC-G850S", "PC-G850S", "PC-G850S", 0x69, 19, false, "PC-G850S.ROM"),
  new PocketModel("PC-G850", "PC-G850", "PC-G850", 0x69, 18, false, "PC-G850.ROM"),
  new PocketModel("PC-E220", "PC-E220", "PC-E220", 0x19, 8, false, "PC-E220.ROM"),
  new PocketModel("PC-E200", "PC-E200", "PC-E200", 0x19, 5, false, "PC-E200.ROM"),
  new PocketModel("PC-G800", "PC-G805・G811・G812・G813・G815・G830", "PC-G805, G811, G812, G813, G815, G830", 0x19, 0, false, "PC-G800.ROM"),
  new PocketModel("PC-G801", "PC-G801（RAM 8KB）", "PC-G801 (8 KB RAM)", 0x19, 4, true, "PC-G801.ROM"),
  new PocketModel("PC-G802", "PC-G802・G803・G820（RAM 8KB）", "PC-G802, G803, G820 (8 KB RAM)", 0x19, 0, true, "PC-G802.ROM"),
];

export const AUTO_USER_COMMAND = "USER0400";
export const BASE_COMMAND = "W0000,003F";
export const RUN_COMMAND = "G100";

export function crc32(data: Uint8Array): number {
  let crc = 0xffffffff;
  for (const b of data) {
    crc ^= b;
    for (let k = 0; k < 8; k++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
  }
  return (~crc) >>> 0;
}

export const hex8 = (n: number): string => (n >>> 0).toString(16).toUpperCase().padStart(8, "0");
