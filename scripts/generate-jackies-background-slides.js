/** Build-time: writes src/constants/jackiesBackgroundSlides.generated.ts from public/backgrounds/office-florals/ (runs before dev/build). */
const { writeBackgroundSlides } = require('./lib/background-slides');

writeBackgroundSlides({
  folder: 'office-florals',
  outFile: 'jackiesBackgroundSlides.generated.ts',
  exportName: 'JACKIES_BACKGROUND_SLIDES',
});
