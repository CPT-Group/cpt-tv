/** Build-time: writes src/constants/juliesBackgroundSlides.generated.ts from public/backgrounds/office-unicorns/ (runs before dev/build). */
const { writeBackgroundSlides } = require('./lib/background-slides');

writeBackgroundSlides({
  folder: 'office-unicorns',
  outFile: 'juliesBackgroundSlides.generated.ts',
  exportName: 'JULIES_BACKGROUND_SLIDES',
});
