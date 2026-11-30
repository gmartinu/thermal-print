import { PrintNode } from '@thermal-print/core';
import { ESCPOSGenerator } from './generator';
import { TreeTraverser } from './traverser';
import { CommandAdapter, ESCPOSCommandAdapter, ESCBematechCommandAdapter } from './command-adapters';

/**
 * Options for converting PrintNodes to ESC/POS commands
 */
/**
 * Font mode for ESC/POS output.
 * Controls which ESC/POS font is used globally, ignoring component fontSize.
 *
 * - "small": Font B 1x1 (56 columns on 80mm paper)
 * - "medium": Font A 1x1 (42 columns on 80mm paper) — default
 */
export type FontMode = 'small' | 'medium';

/**
 * How much of the component styling the renderer honours.
 *
 * - "legacy" (default): exactly the output shipped before DEV-2390. fontSize,
 *   margin, padding and Page margins are ignored, as they always were. Every
 *   printer already in the field keeps receiving the same bytes.
 * - "rico": fontSize (three levels, relative to fontMode), vertical
 *   margin/padding, horizontal padding, Page margins and per-column styling
 *   inside a row are honoured, bringing ESC/POS output closer to the PDF one.
 *
 * Layout bugs (alignItems that did not reach children, empty View height,
 * rows of three or more columns, cells that truncated instead of wrapping,
 * images ignoring the parent width) are fixed in BOTH modes — they were never
 * intentional behaviour.
 */
export type StyleMode = 'legacy' | 'rico';

export interface PrintNodeToESCPOSOptions {
  paperWidth?: number; // Width in characters (default: 48 for 80mm thermal)
  encoding?: string; // Character encoding (default: 'utf-8')
  debug?: boolean; // Enable debug output
  cut?: boolean | 'full' | 'partial'; // Cut paper after printing (default: 'full')
  feedBeforeCut?: number; // Lines to feed before cutting (default: 3)
  commandAdapter?: CommandAdapter | 'escpos' | 'escbematech'; // Command protocol adapter (default: 'escpos')
  fontMode?: FontMode; // Global font mode — overrides fontSize-based font selection (default: 'medium')
  compact?: boolean; // Minimal line spacing (0 dots) — works with any fontMode (default: false)
  styleMode?: StyleMode; // How much component styling to honour (default: 'legacy')
  /**
   * The factor every fontSize in the tree was already multiplied by (e.g. the
   * print zoom pdv-web applies, 0.48 on 58mm). fontSize is divided by it
   * before a font level is chosen, so zoomed body text keeps the base font.
   * Only read by styleMode "rico"; default 1 (no scaling).
   */
  fontSizeScale?: number;
  printAccents?: boolean; // Select CP860 (ESC t) so accented text prints; off = no ESC t (default: false). The caller must stop transliterating to ASCII.
}

/**
 * Create command adapter based on configuration
 */
function createCommandAdapter(config?: CommandAdapter | 'escpos' | 'escbematech'): CommandAdapter {
  // If no config provided, default to ESC/POS
  if (!config) {
    return new ESCPOSCommandAdapter();
  }

  // If it's already a CommandAdapter instance, return it
  if (typeof config === 'object' && 'getName' in config) {
    return config;
  }

  // If it's a string identifier, create the appropriate adapter
  if (config === 'escpos') {
    return new ESCPOSCommandAdapter();
  } else if (config === 'escbematech') {
    return new ESCBematechCommandAdapter();
  }

  // Default to ESC/POS if unknown
  return new ESCPOSCommandAdapter();
}

/**
 * Converts PrintNode tree to ESC/POS buffer
 *
 * This is the main entry point for @thermal-print/escpos.
 * Takes a universal PrintNode IR and converts it to ESC/POS commands.
 *
 * @param printNode - Root PrintNode of the tree to convert
 * @param options - Conversion options
 * @returns Uint8Array containing ESC/POS commands ready to be sent to printer
 *
 * @example
 * ```typescript
 * const printTree: PrintNode = {
 *   type: 'document',
 *   props: {},
 *   children: [
 *     {
 *       type: 'text',
 *       props: { children: 'Hello World' },
 *       children: [],
 *       style: { textAlign: 'center', fontSize: 20 }
 *     }
 *   ],
 *   style: {}
 * };
 *
 * const buffer = await printNodesToESCPOS(printTree, {
 *   paperWidth: 48,
 *   cut: 'full'
 * });
 * ```
 */
export async function printNodesToESCPOS(
  printNode: PrintNode,
  options?: PrintNodeToESCPOSOptions
): Promise<Uint8Array> {
  const {
    paperWidth: paperWidthOverride,
    encoding = "utf-8",
    debug = false,
    cut = "full", // Default to full cut
    feedBeforeCut = 3, // Default to 3 lines feed before cut
    commandAdapter: commandAdapterConfig, // Command protocol adapter
    fontMode = "medium", // Default to Font A 42 cols
    compact = false, // Minimal line spacing
    styleMode = "legacy", // Byte-compatible with pre-DEV-2390 output
    printAccents = false, // DEV-2803: off = byte-identical to before
    fontSizeScale = 1, // DEV-2390 r3: legacy ignores it
  } = options || {};

  // Determine paperWidth based on fontMode (unless explicitly overridden)
  // Values calibrated for 80mm thermal printers (e.g., MP-4200 TH):
  //   Font A (medium): 42 chars per line
  //   Font B (small):  56 chars per line
  const fontModePaperWidths: Record<string, number> = {
    small: 56,
    medium: 42,
  };
  const paperWidth = paperWidthOverride ?? fontModePaperWidths[fontMode] ?? 42;

  // Create command adapter (defaults to ESC/POS if not provided)
  const commandAdapter = createCommandAdapter(commandAdapterConfig);

  if (debug) {
    console.log(`Using command adapter: ${commandAdapter.getName()}`);
    console.log(`Font mode: ${fontMode} (paperWidth: ${paperWidth}), style mode: ${styleMode}`);
    console.log("\n========== PRINT NODE TREE (JSON) ==========");
    console.log(JSON.stringify(printNode, null, 2));
    console.log("============================================\n");
  }

  // Create ESC/POS generator with command adapter, font mode and compact flag
  const generator = new ESCPOSGenerator(
    paperWidth,
    encoding,
    debug,
    commandAdapter,
    fontMode,
    compact,
    styleMode,
    printAccents,
    fontSizeScale
  );

  // Traverse tree and generate commands
  const traverser = new TreeTraverser(generator);
  await traverser.traverse(printNode);

  // Add cut command if requested
  if (cut !== false) {
    if (cut === "full") {
      generator.cutFullWithFeed(feedBeforeCut);
    } else if (cut === "partial" || cut === true) {
      generator.cutPartialWithFeed(feedBeforeCut);
    }
  }

  // Get final buffer
  const buffer = generator.getBuffer();

  return buffer;
}
