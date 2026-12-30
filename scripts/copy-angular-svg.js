const { copyFileSync, globSync, mkdirSync } = require('node:fs');
const { dirname, join, relative } = require('node:path');

for (const source of globSync('assets/{icons,illustrations}/**/*.svg')) {
  const destination = join('dist/assets/angular/svg-raw', relative('assets', source));
  mkdirSync(dirname(destination), { recursive: true });
  copyFileSync(source, destination);
}
