# G850 RomDump Web — dump the ROM in the browser

[日本語](README.md)

A web app that reads the built-in ROM of a PC-G850, PC-E200 or PC-G800 series pocket computer over the 11-pin SIO (serial port) and makes a ROM file of it. It is a TypeScript port of the Windows app [G850RomDump](https://github.com/litchi-gh/pc-g850_tools/tree/main/RomDump), with the same steps and checks.

**Site: <https://g850web.github.io/romdump/>**

**On the machine you type only `MON` `USER0400` `R` `G100`.** Then every page and the base come to the PC by themselves ("Auto"). The "Next" box tells you what to do on the machine and on the PC.

## Not yet tried on a real machine

This web version has not been tried over the 11-pin port of a real machine. What has been checked:

| Checked | How |
|---|---|
| The helper programs (Auto and page by page) are byte for byte those of the Windows app, for every model | Unit tests (`tests/helper.test.ts`, against values made by the Windows app) |
| Checking what comes, telling the pages, the two matching copies, building the ROM file and the g800 files | Unit tests (`tests/session.test.ts`, ported from the Windows app's tests) |
| Connecting, sending the helper, receiving, the ROM file download, reading back after a reload, the backup download before clearing and restoring from it, English | A page test in Chrome (`tests/e2e_test.py`, with a test port in place of the serial port) |

The helper programs themselves were checked with the Windows app ([G850RomDump README](https://github.com/litchi-gh/pc-g850_tools/tree/main/RomDump), Japanese).

## What you need

- The pocket computer and a USB serial cable for its 11-pin port
- Chrome or Edge on a PC (for Web Serial; Firefox, Safari and phone browsers cannot be used)

## How to use

1. Open the site, choose the model, the speed and the flow control, and press [Connect]. Choose the cable's port in the browser's list.
2. Do what the "Next" box and the steps on the left say, on the machine and on the PC.
3. When everything has come, press [Make the ROM file]. It goes to your downloads folder.

The page counts and ports are from [ht_deko's article](https://qiita.com/ht_deko/items/87cadc38c9693b8d9615) and [fu-sen's readrom](https://github.com/fu-sen/readrom).

## Joining a split ROM

Puts the files of a ROM dumped page by page into one ROM file (`joined.rom`) for the PC-G850 emulator. It needs no model and does not touch what came above.

1. Press [Choose the files and join...] at the bottom of the page.
2. Choose all the files in the folder.

It reads g800's `base.txt` and `rom00.txt`, `rom01.txt` ...; Intel HEX also as `.ihx` and `.hex`; the binaries `rom00.bin` and `base.bin`; `rom00-c000.ihx` to `rom00-f000.ihx` (4 KB each, dumped on an 8 KB RAM machine); and `bank0.bin`, `bank1.bin` .... The file made is the 64 bytes of the base (when there is one), then the pages in order. A page missing in the middle, or an Intel HEX file cut short, stops it with the name of the file. A page count of no model is asked about first.

## Differences from the Windows app

| | Windows app | Web app |
|---|---|---|
| What came | `received` in the save folder | In the browser (IndexedDB), per model; a reload carries on |
| What failed the checks | Saved in `rejected` | Not kept (the log says why) |
| ROM file | The save folder | A download |
| Export for g800 | The save folder | A folder you choose (a download where the browser cannot) |
| Clearing what came | Deletes the files | First saves all of it as `<model>-received.txt` (nothing is cleared unless it is saved); loading that file brings it back |
| Flow control | RS/CS, Xon/Xoff, none | RS/CS, none (Web Serial has no Xon/Xoff) |

Nothing you receive leaves your browser and PC.

## Building

Needs Node.js 20 or later.

```sh
npm install
npm run build    # makes docs/app.js
npm run check    # type check
npm test         # unit tests
uv run --no-project --with playwright python tests/e2e_test.py   # page test in Chrome (after build)
```

`docs/` is served as it is by GitHub Pages.

## License

[MIT](LICENSE)

The font of the page, DotGothic16 (`docs/fonts/`), is under the SIL Open Font License 1.1 ([docs/fonts/OFL.txt](docs/fonts/OFL.txt)).
