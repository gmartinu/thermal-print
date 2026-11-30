/**
 * DEV-2390 r3: Rico on 58mm cut every body line at column 32.
 *
 * pdv-web scales every fontSize by the page zoom (0.48 on 58mm), so body text
 * reached the lib at fontSize <= 10, was levelled down to Font B and laid out
 * at 42 columns — on printers whose Font B is as wide as Font A (KP-1025) the
 * head wrapped at column 32. Two guards:
 *
 * - `fontSizeScale`: the caller's zoom; fontSize is divided by it before the
 *   level is chosen, so zoomed body text stays at the document's base level.
 * - Hard clamp: no printed line is wider than `paperWidth` columns, whatever
 *   the font level. A level narrower than the base never gets more characters
 *   than the base level has.
 *
 * Legacy goldens below were recorded BEFORE the change: `legacy` must stay
 * byte-identical, with or without `fontSizeScale`.
 */

import { strict as assert } from "node:assert";
import { describe, it } from "node:test";

import { printNodesToESCPOS, type PrintNodeToESCPOSOptions } from "../src/converter";
import { cafe58mm, doc, page, PDV_ZOOM_58MM, richStyles, simpleReceipt, text, view, zoomedCaixaFechamento } from "./fixtures";
import { decodeForHumans, loadOrWriteGolden, toHex } from "./snapshot";
import {
  columnsForLevel,
  effectiveColumnUnits,
  fontSizeLevelDelta,
  normalizeFontSizeScale,
  resolveFontLevel,
} from "../src/styles";

const RICO_58: PrintNodeToESCPOSOptions = { styleMode: "rico", paperWidth: 32, fontMode: "medium" };
const RICO_80: PrintNodeToESCPOSOptions = { styleMode: "rico", fontMode: "medium" };
const ESC_BANG_FONT_B = 0x01;
const ESC_BANG_DOUBLE_WIDTH = 0x20;

interface PrintedLine {
  text: string;
  /** Width in Font A 1x1 columns, counting a Font B character as a full column. */
  columns: number;
  fontB: boolean;
}

/**
 * The printed lines with the ESC ! mode they print in. A Font B character is
 * counted as one whole column on purpose: on the KP-1025 it is as wide as
 * Font A, and the clamp promises the line fits either way.
 */
function printedLines(buffer: Uint8Array): PrintedLine[] {
  let mode = 0;
  return decodeForHumans(buffer)
    .split("\n")
    .map((raw) => {
      let textOut = "";
      let columns = 0;
      let fontB = false;
      for (const match of raw.matchAll(/<([^>]*)>|([^<]+)/g)) {
        const [, tag, plain] = match;
        let chars = 0;
        if (plain !== undefined) {
          chars = plain.length;
          textOut += plain;
        } else if (tag.startsWith("ESC ! ")) {
          mode = parseInt(tag.slice(6), 16);
        } else if (/^[89a-f][0-9a-f]$/.test(tag)) {
          // A CP860 character above ASCII; bytes below 0x20 are command
          // arguments the decoder does not label, never printed characters.
          chars = 1;
          textOut += "?";
        }
        if (chars > 0) {
          columns += chars * (mode & ESC_BANG_DOUBLE_WIDTH ? 2 : 1);
          if (mode & ESC_BANG_FONT_B) fontB = true;
        }
      }
      return { text: textOut, columns, fontB };
    });
}

async function render(node: any, options: PrintNodeToESCPOSOptions): Promise<PrintedLine[]> {
  return printedLines(await printNodesToESCPOS(node, options));
}

function assertFits(lines: PrintedLine[], paperWidth: number, label: string): void {
  for (const line of lines) {
    assert.ok(
      line.columns <= paperWidth,
      `${label}: "${line.text}" takes ${line.columns} columns on a ${paperWidth}-column paper`
    );
  }
}

const FIXTURES = [
  { name: "caixa-fechamento-zoom-0.48", node: () => zoomedCaixaFechamento() },
  { name: "caixa-fechamento-unscaled", node: () => zoomedCaixaFechamento(1) },
  { name: "simple-receipt", node: simpleReceipt },
  { name: "cafe-58mm", node: cafe58mm },
  { name: "rich-styles", node: richStyles },
];

async function renderAll(options: PrintNodeToESCPOSOptions) {
  const entries = [];
  for (const fixture of FIXTURES) {
    entries.push({ name: fixture.name, buffer: await printNodesToESCPOS(fixture.node(), options) });
  }
  return entries;
}

describe("legacy ignores fontSizeScale (byte-identical)", () => {
  const VARIANTS = [
    { file: "legacy-font-scale-58mm.snap", options: { paperWidth: 32 } as PrintNodeToESCPOSOptions },
    { file: "legacy-font-scale-80mm.snap", options: {} as PrintNodeToESCPOSOptions },
  ];

  for (const variant of VARIANTS) {
    it(`keeps the pre-change bytes — ${variant.file}`, async () => {
      const plain = await renderAll(variant.options);
      const golden = loadOrWriteGolden(variant.file, plain);
      const withScale = await renderAll({ ...variant.options, fontSizeScale: PDV_ZOOM_58MM });

      for (let i = 0; i < plain.length; i++) {
        assert.equal(toHex(plain[i].buffer), golden[plain[i].name], `${plain[i].name} moved in legacy`);
        assert.equal(
          toHex(withScale[i].buffer),
          golden[plain[i].name],
          `${plain[i].name}: fontSizeScale leaked into legacy`
        );
      }
    });
  }
});

describe("rico with the PDV zoom (fontSizeScale)", () => {
  const VARIANTS = [
    { file: "rico-font-scale-58mm.snap", options: { ...RICO_58, fontSizeScale: PDV_ZOOM_58MM }, width: 32 },
    { file: "rico-font-scale-80mm.snap", options: { ...RICO_80, fontSizeScale: PDV_ZOOM_58MM }, width: 42 },
  ];

  for (const variant of VARIANTS) {
    it(`records the zoomed rendering — ${variant.file}`, async () => {
      const entries = await renderAll(variant.options);
      const golden = loadOrWriteGolden(variant.file, entries);
      for (const entry of entries) {
        assert.equal(toHex(entry.buffer), golden[entry.name], `${entry.name} changed`);
      }
    });

    it(`prints zoomed body text in Font A and fits ${variant.width} columns`, async () => {
      const lines = await render(zoomedCaixaFechamento(), variant.options);
      assertFits(lines, variant.width, variant.file);

      for (const label of [
        "Comprovante de fechamento",
        "abertura:",
        "FORMAS DE PAGAMENTO",
        "VALOR PAGO",
        "Dinheiro",
      ]) {
        const line = lines.find((l) => l.text.includes(label));
        assert.ok(line, `${label} printed`);
        assert.equal(line.fontB, false, `${label} prints in Font A, the PDF body size`);
      }

      // Words and values stay whole ("ca|ixa", "V|ALOR PAGO", "20/11/2|026"
      // in the field photos): a 34-character title wraps by word on 58mm.
      assert.ok(lines.some((l) => l.text.includes("20/11/2026 08:15:32")));
      assert.ok(lines.some((l) => /(^|\s)caixa(\s|$)/.test(l.text)));
      assert.ok(lines.some((l) => l.text.includes("VALOR PAGO")));
    });

    it(`keeps a legitimately small fontSize in Font B — ${variant.file}`, async () => {
      const lines = await render(zoomedCaixaFechamento(), variant.options);
      const footer = lines.filter((l) => l.text.includes("Rodape") || l.text.includes("linha"));
      assert.ok(footer.length > 0 && footer.every((l) => l.fontB), "unscaled 9pt still means condensed");
    });
  }

  it("matches the unscaled document level for level", async () => {
    const zoomed = await printNodesToESCPOS(zoomedCaixaFechamento(), { ...RICO_58, fontSizeScale: PDV_ZOOM_58MM });
    const unscaled = await printNodesToESCPOS(zoomedCaixaFechamento(1), RICO_58);
    assert.equal(toHex(zoomed), toHex(unscaled));
  });
});

describe("hard clamp: no line wider than paperWidth", () => {
  it("Rico 58mm WITHOUT fontSizeScale (the field config) never passes column 32", async () => {
    // Before the clamp the Font B body went out at 41 columns and the KP-1025
    // cut "ca|ixa", "Ven|da", "V|ALOR PAGO" and "20/11/2|026".
    for (const fixture of FIXTURES) {
      assertFits(await render(fixture.node(), RICO_58), 32, `rico 58mm ${fixture.name}`);
    }
  });

  it("Rico 80mm never passes column 42, Font B lines included", async () => {
    for (const fixture of FIXTURES) {
      assertFits(await render(fixture.node(), RICO_80), 42, `rico 80mm ${fixture.name}`);
    }
  });

  it("fontMode small keeps its 56 Font B columns", async () => {
    const long = "x".repeat(80);
    const lines = await render(doc([page({}, [text({}, long)])]), { styleMode: "rico", fontMode: "small" });
    assert.ok(lines.some((l) => l.text === "x".repeat(56)));
    assertFits(lines, 56, "rico small");
  });

  it("wraps a centred row that does not fit instead of letting the printer cut it", async () => {
    const node = doc([
      page({}, [
        view({ flexDirection: "row", justifyContent: "center" }, [
          text({}, "Operador: Maria da Silva"),
          text({}, "Caixa 01 - Loja Centro"),
        ]),
      ]),
    ]);
    const lines = await render(node, RICO_58);
    assertFits(lines, 32, "centred row");
    assert.ok(lines.some((l) => l.text.includes("Operador: Maria da Silva")));
  });

  it("indents padded Font B lines within the paper", async () => {
    const node = doc([
      page({ paddingLeft: 16, paddingRight: 16 }, [text({ fontSize: 8 }, "y".repeat(90))]),
    ]);
    assertFits(await render(node, RICO_58), 32, "padded 58mm");
    assertFits(await render(node, RICO_80), 42, "padded 80mm");
  });

  it("keeps the side pads of a centred 2x2 row inside paperWidth (golden)", async () => {
    // pdv-web PedidoPreview at zoom 0.48: a 1-column pad on each side used to
    // go out as one double-width space per side, " ITENS DO PEDIDO " = 34
    // columns on a 32-column head.
    const node = doc([
      page({ paddingLeft: 5, paddingRight: 5 }, [
        text({ textAlign: "center", fontSize: 10.56, fontWeight: "bold" }, "ITENS DO PEDIDO"),
      ]),
    ]);
    const buffer = await printNodesToESCPOS(node, { ...RICO_58, fontSizeScale: PDV_ZOOM_58MM });
    const golden = loadOrWriteGolden("rico-pad-2x2-58mm.snap", [{ name: "itens-do-pedido", buffer }]);
    assert.equal(toHex(buffer), golden["itens-do-pedido"], "itens-do-pedido changed");

    const lines = printedLines(buffer);
    assertFits(lines, 32, "centred 2x2 row");
    const row = lines.find((l) => l.text.includes("ITENS DO PEDIDO"));
    assert.equal(row?.text, " ITENS DO PEDIDO", "prints 2x2 with the left pad, trailing pad dropped");
    assert.equal(row?.columns, 32);
  });
});

describe("fontSizeScale and clamp helpers", () => {
  it("divides fontSize by the scale before levelling", () => {
    assert.equal(fontSizeLevelDelta(5.76), -1, "unscaled thresholds read zoomed body as small");
    assert.equal(fontSizeLevelDelta(5.76, 0.48), 0);
    assert.equal(fontSizeLevelDelta("10.56px", 0.48), 1);
    assert.equal(fontSizeLevelDelta(4.32, 0.48), -1, "a real 9pt stays one level down");
    assert.equal(resolveFontLevel(1, 5.76, 0.48), 1);
  });

  it("treats a missing or invalid scale as no scaling", () => {
    for (const bad of [undefined, 0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      assert.equal(normalizeFontSizeScale(bad), 1, String(bad));
      assert.equal(fontSizeLevelDelta(8, bad), -1, String(bad));
    }
    assert.equal(normalizeFontSizeScale(0.48), 0.48);
  });

  it("never gives a narrower level more columns than the base", () => {
    assert.equal(effectiveColumnUnits(1, 0), 1);
    assert.equal(effectiveColumnUnits(1, 2), 2);
    assert.equal(effectiveColumnUnits(0, 0), 0.75);
    assert.equal(effectiveColumnUnits(0, 1), 1);
    assert.equal(columnsForLevel(56, 0, 0), 56);
    assert.equal(columnsForLevel(56, 0, 1), 42);
  });

  it("keeps the 2x2 fallback when the title is scaled", async () => {
    // 22pt x 0.48: 2x2 fits "TOTAL" on 58mm but not a 20-character title
    const node = doc([
      page({}, [
        text({ fontSize: 10.56 }, "TOTAL"),
        text({ fontSize: 10.56 }, "FECHAMENTO DE CAIXA X"),
      ]),
    ]);
    const lines = await render(node, { ...RICO_58, fontSizeScale: PDV_ZOOM_58MM });
    const total = lines.find((l) => l.text.includes("TOTAL"));
    assert.equal(total?.columns, 10, "TOTAL prints double width");
    const title = lines.find((l) => l.text.includes("FECHAMENTO"));
    assert.equal(title?.columns, 21, "a title that does not fit 2x2 falls back to Font A");
  });
});
