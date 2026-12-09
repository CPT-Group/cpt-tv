/** Build-time: writes src/constants/financeBackgroundSlides.generated.ts from public/backgrounds/office-finance/ (runs before dev/build). */
const { writeBackgroundSlides } = require('./lib/background-slides');

writeBackgroundSlides({
  folder: 'office-finance',
  outFile: 'financeBackgroundSlides.generated.ts',
  exportName: 'FINANCE_BACKGROUND_SLIDES',
});
