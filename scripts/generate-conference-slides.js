/** Build-time: writes src/constants/conferenceBackgroundSlides.generated.ts from public/backgrounds/conference-room/ (runs before dev/build). */
const { writeBackgroundSlides } = require('./lib/background-slides');

writeBackgroundSlides({
  folder: 'conference-room',
  outFile: 'conferenceBackgroundSlides.generated.ts',
  exportName: 'CONFERENCE_BACKGROUND_SLIDES',
});
