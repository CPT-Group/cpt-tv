/**
 * Build-time helper: lists every image under one public/backgrounds/<folder>/ and writes a
 * generated constants file for that screen's BackgroundSlideshow. No API, no third-party deps.
 *
 * The list is sorted (natural order), so a build only changes the generated file when the folder
 * changes. Which images a screen shows on a given day is chosen at runtime (pickDailySlides).
 */

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const IMAGE_EXT = new Set(['.jpg', '.jpeg', '.jfif', '.png', '.gif', '.webp', '.svg', '.bmp', '.avif']);
const naturalOrder = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });

function collectImages(dir, baseUrl, relativeDir = '') {
  if (!fs.existsSync(dir)) return [];
  const slides = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const rel = relativeDir ? `${relativeDir}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      slides.push(...collectImages(path.join(dir, entry.name), baseUrl, rel));
    } else if (IMAGE_EXT.has(path.extname(entry.name).toLowerCase())) {
      slides.push(`${baseUrl}/${rel}`);
    }
  }
  return slides;
}

/**
 * @param {{ folder: string, outFile: string, exportName: string }} spec
 *   folder: name under public/backgrounds; outFile: name under src/constants.
 */
function writeBackgroundSlides({ folder, outFile, exportName }) {
  const baseUrl = `/backgrounds/${folder}`;
  const slides = collectImages(path.join(ROOT, 'public', 'backgrounds', folder), baseUrl).sort(naturalOrder.compare);
  const content =
    `/** Auto-generated from public/backgrounds/${folder}/ – do not edit manually */\n\n` +
    `export const ${exportName} = [\n${slides.map((s) => `  '${s}',`).join('\n')}\n] as const;\n`;
  fs.writeFileSync(path.join(ROOT, 'src', 'constants', outFile), content, 'utf8');
}

module.exports = { writeBackgroundSlides };
