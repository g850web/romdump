// The helpers must be byte for byte those of the Windows app (they were tried on the machine).
// helper-expected.txt was written by G850RomDump.Core (HelperProgram.IntelHex, AutoIntelHex and TypingList).
import { test } from "node:test";
import * as assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { assembleManual, autoHex, binaryOf, manualHex, readIdLine, typingList } from "../src/core/helper";
import { MODELS } from "../src/core/model";

const crlf = (s: string) => s.replace(/\r\n/g, "\n");

test("helpers are the same as G850RomDump's", () => {
  let out = "";
  for (const m of MODELS) {
    out += `== manual ${m.romFile}\n` + crlf(manualHex(m));
    out += `== auto ${m.romFile}\n` + crlf(autoHex(m, [0, 1, 3, 2]));
    out += `== autobase ${m.romFile}\n` + crlf(autoHex(m, []));
    out += `== typing ${m.romFile}\n` + typingList(binaryOf(assembleManual(m))) + "\n";
  }
  assert.equal(out, readFileSync(new URL("../../tests/helper-expected.txt", import.meta.url), "utf8"));
});

test("id line", () => {
  assert.deepEqual(readIdLine("#ROMDUMP 13 14 0A"), [0x13, 0x14, 0x0a]);
  assert.deepEqual(readIdLine("#ROMDUMP"), []);
  assert.equal(readIdLine("#ROMDUMP NG"), undefined);
  assert.equal(readIdLine(":10000000"), undefined);
});
