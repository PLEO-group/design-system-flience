const fs = require('fs');
const path = require('path');
const { default: StyleDictionary } = require('style-dictionary');

const ROOT = __dirname;
const DIST_DIR = path.join(ROOT, 'dist');
const TEMP_DIR = path.join(ROOT, '.style-dictionary-tmp');

const TOKEN_SOURCES = {
  colorBase: 'tokens/Color/Core/Value.json',
  colorLight: 'tokens/Color/Semantic/Light.json',
  colorDark: 'tokens/Color/Semantic/Dark.json',
  spaceBase: 'tokens/Space/Core-www/Value.json',
  spaceDesktop: 'tokens/Space/Semantic-www/Desktop.json',
  spaceLaptop: 'tokens/Space/Semantic-www/Laptop.json',
  spaceTablet: 'tokens/Space/Semantic-www/Tablet.json',
  spaceMobile: 'tokens/Space/Semantic-www/Mobile.json',
  typeBase: 'tokens/Type/Core-www/Value.json',
  typeDesktop: 'tokens/Type/Semantic-www/Desktop.json',
  typeLaptop: 'tokens/Type/Semantic-www/Laptop.json',
  typeTablet: 'tokens/Type/Semantic-www/Tablet.json',
  typeMobile: 'tokens/Type/Semantic-www/Mobile.json',
};

function readJson(relativePath) {
  return JSON.parse(fs.readFileSync(path.join(ROOT, relativePath), 'utf8'));
}

function normalizeTokenType(type) {
  return type || 'token';
}

function normalizeDtcg(node) {
  if (Array.isArray(node)) {
    return node.map(normalizeDtcg);
  }

  if (!node || typeof node !== 'object') {
    return node;
  }

  const hasDtcgValue = Object.prototype.hasOwnProperty.call(node, '$value');
  const hasLegacyValue = Object.prototype.hasOwnProperty.call(node, 'value');

  if (hasDtcgValue || hasLegacyValue) {
    const value = hasDtcgValue ? node.$value : node.value;
    const type = hasDtcgValue ? node.$type : node.type;

    return {
      value,
      type: normalizeTokenType(type),
    };
  }

  return Object.entries(node).reduce((acc, [key, value]) => {
    if (!key.startsWith('$')) {
      acc[key] = normalizeDtcg(value);
    }

    return acc;
  }, {});
}

function writeNormalizedTokens(tempDir) {
  return Object.fromEntries(
    Object.entries(TOKEN_SOURCES).map(([key, source]) => {
      const targetPath = path.join(tempDir, `${key}.json`);
      fs.writeFileSync(targetPath, JSON.stringify(normalizeDtcg(readJson(source)), null, 2));
      return [key, path.relative(ROOT, targetPath).replace(/\\/g, '/')];
    })
  );
}

function toKebab(value) {
  return String(value)
    .trim()
    .replace(/([a-z0-9])([A-Z])/g, '$1-$2')
    .replace(/[\s_./]+/g, '-')
    .replace(/-+/g, '-')
    .toLowerCase();
}

function isColorToken(token) {
  return token.type === 'color' || token.original?.type === 'color';
}

function isSpaceToken(token) {
  return tokenPath(token)[0] === 'space';
}

function tokenPath(token) {
  return token.path.map(toKebab).filter(Boolean);
}

function cssVariableName(token) {
  const parts = tokenPath(token);

  if (isColorToken(token) && parts[0] !== 'color') {
    parts.unshift('color');
  }

  return `--${parts.join('-')}`;
}

function referenceToCssVariable(value, token) {
  if (typeof value !== 'string' || !value.startsWith('{') || !value.endsWith('}')) {
    return null;
  }

  const parts = value.slice(1, -1).split('.').map(toKebab).filter(Boolean);

  if (isColorToken(token) && parts[0] !== 'color') {
    parts.unshift('color');
  }

  return `var(--${parts.join('-')})`;
}

function needsPixelUnit(token) {
  const parts = tokenPath(token);
  const joined = parts.join('-');
  const last = parts[parts.length - 1];

  return (
    joined.startsWith('font-size') ||
    joined.startsWith('line-height') ||
    joined.startsWith('letter-spacing') ||
    joined.startsWith('space') ||
    last === 'size' ||
    last === 'line-height' ||
    last === 'letter-spacing'
  );
}

function formatCssValue(token, options = {}) {
  if (options.outputReferences) {
    const reference = referenceToCssVariable(token.original?.value, token);

    if (reference) {
      return reference;
    }
  }

  const value = token.value;

  if (typeof value === 'number') {
    return needsPixelUnit(token) ? `${value}px` : String(value);
  }

  if (typeof value === 'string' && /^-?\d+(\.\d+)?$/.test(value) && needsPixelUnit(token)) {
    return `${value}px`;
  }

  if (
    (tokenPath(token).join('-').startsWith('font-family') || tokenPath(token).at(-1) === 'family') &&
    typeof value === 'string' &&
    value.includes(' ')
  ) {
    return `"${value.replace(/"/g, '\\"')}"`;
  }

  return String(value);
}

function outputBlock(lines, selector) {
  return `${selector} {
${lines.map((line) => `  ${line}`).join('\n')}
}`;
}

function sourceFileName(filePath) {
  return path.basename(filePath || '');
}

function filterSourceTokens(dictionary, sourceFiles) {
  const sourceFileNames = new Set(sourceFiles.map((filePath) => path.basename(filePath)));
  return dictionary.allTokens.filter((token) => sourceFileNames.has(sourceFileName(token.filePath)));
}

function uniqueLines(tokens, formatter) {
  const seen = new Set();
  const lines = [];

  tokens.forEach((token) => {
    const name = cssVariableName(token);

    if (seen.has(name)) {
      return;
    }

    seen.add(name);
    lines.push(formatter(token));
  });

  return lines;
}

function buildCoreCss({ dictionary, options }) {
  const lines = uniqueLines(dictionary.allTokens, (token) => {
    return `${cssVariableName(token)}: ${formatCssValue(token)};`;
  });

  return outputBlock(lines, options.selector || ':root');
}

function buildSemanticCss({ dictionary, options }) {
  const tokens = filterSourceTokens(dictionary, options.sourceFiles || []);
  const lines = uniqueLines(tokens, (token) => {
    return `${cssVariableName(token)}: ${formatCssValue(token, { outputReferences: true })};`;
  });

  return outputBlock(lines, options.selector || ':root');
}

function buildTailwindCss({ dictionary, options }) {
  const lines = uniqueLines(dictionary.allTokens, (token) => {
    const name = cssVariableName(token);
    return `${name}: var(${name});`;
  });
  const seen = new Set(lines.map(declarationName).filter(Boolean));

  dictionary.allTokens.forEach((token) => {
    if (!isSpaceToken(token)) {
      return;
    }

    const name = cssVariableName(token);
    const spacingName = `--spacing-${name.slice(2)}`;

    if (seen.has(spacingName)) {
      return;
    }

    seen.add(spacingName);
    lines.push(`${spacingName}: var(${name});`);
  });

  return outputBlock(lines, options.selector || '@theme');
}

function buildScssVariables({ dictionary, options }) {
  const tokens = filterSourceTokens(dictionary, options.sourceFiles || []);

  return uniqueLines(tokens, (token) => {
    return `$${cssVariableName(token).slice(2)}: ${formatCssValue(token)} !default;`;
  }).join('\n');
}

function registerHooks() {
  // Keep the published hex representation of colors with alpha.
  for (const name of ['css', 'scss']) {
    StyleDictionary.registerTransformGroup({
      name: `flience/${name}`,
      transforms: StyleDictionary.hooks.transformGroups[name].map((transform) =>
        transform === 'color/css' ? 'color/hex' : transform
      ),
    });
  }

  StyleDictionary.registerFormat({
    name: 'flience/css-core-variables',
    format: buildCoreCss,
  });

  StyleDictionary.registerFormat({
    name: 'flience/css-semantic-variables',
    format: buildSemanticCss,
  });

  StyleDictionary.registerFormat({
    name: 'flience/css-tailwind-theme',
    format: buildTailwindCss,
  });

  StyleDictionary.registerFormat({
    name: 'flience/scss-variables',
    format: buildScssVariables,
  });
}

function build(config) {
  return new StyleDictionary(config).buildAllPlatforms();
}

function cssFile(destination, format, options = {}) {
  return {
    destination,
    format,
    options,
  };
}

function getSemanticConfig({ name, include, source, selector, cssDestination, scssDestination }) {
  return {
    include,
    source,
    platforms: {
      css: {
        transformGroup: 'flience/css',
        buildPath: 'dist/css/',
        files: [
          cssFile(cssDestination, 'flience/css-semantic-variables', {
            selector,
            sourceFiles: source,
          }),
        ],
      },
      scss: {
        transformGroup: 'flience/scss',
        buildPath: 'dist/scss/',
        files: [
          {
            destination: scssDestination || `_variables_${name}.scss`,
            format: 'flience/scss-variables',
            options: {
              sourceFiles: source,
            },
          },
        ],
      },
    },
  };
}

function cleanOutput() {
  ['css', 'scss', 'js', 'fonts', 'react', 'types'].forEach((directory) => {
    fs.rmSync(path.join(DIST_DIR, directory), { recursive: true, force: true });
  });
}

function readDistCss(fileName) {
  return fs.readFileSync(path.join(DIST_DIR, 'css', fileName), 'utf8').trim();
}

function writeDistCss(fileName, content) {
  fs.writeFileSync(path.join(DIST_DIR, 'css', fileName), `${content.trim()}\n`);
}

function indentLines(lines, spaces) {
  const padding = ' '.repeat(spaces);
  return lines.map((line) => `${padding}${line}`).join('\n');
}

function readCssDeclarationLines(fileName) {
  const css = readDistCss(fileName);
  const start = css.indexOf('{');
  const end = css.lastIndexOf('}');

  if (start === -1 || end === -1 || end <= start) {
    throw new Error(`Cannot read CSS declarations from ${fileName}`);
  }

  return css
    .slice(start + 1, end)
    .trim()
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
}

function readCssSelector(fileName) {
  const css = readDistCss(fileName);
  const start = css.indexOf('{');

  if (start === -1) {
    throw new Error(`Cannot read CSS selector from ${fileName}`);
  }

  return css.slice(0, start).trim();
}

function declarationName(line) {
  return line.match(/^\s*(--[^:]+):/)?.[1];
}

function appendUniqueDeclarationLines(lines, extraLines) {
  const seen = new Set(lines.map(declarationName).filter(Boolean));
  const merged = [...lines];

  extraLines.forEach((line) => {
    const name = declarationName(line);

    if (!name || seen.has(name)) {
      return;
    }

    seen.add(name);
    merged.push(line);
  });

  return merged;
}

function resolveDtcgPathValue(root, parts) {
  const node = parts.reduce((current, part) => current?.[part], root);

  if (!node || typeof node !== 'object') {
    return node;
  }

  if (Object.prototype.hasOwnProperty.call(node, '$value')) {
    return node.$value;
  }

  if (Object.prototype.hasOwnProperty.call(node, 'value')) {
    return node.value;
  }

  return undefined;
}

function resolveDtcgValue(value, tokenRoot) {
  if (typeof value === 'string' && value.startsWith('{') && value.endsWith('}')) {
    return resolveDtcgPathValue(tokenRoot, value.slice(1, -1).split('.'));
  }

  return value;
}

function toCssNumber(value) {
  if (typeof value === 'number') {
    return String(value);
  }

  if (typeof value !== 'string') {
    return null;
  }

  const normalized = value.trim().replace(/px$/, '');
  return /^-?\d+(\.\d+)?$/.test(normalized) ? normalized : null;
}

function tokenValue(token) {
  if (!token || typeof token !== 'object') {
    return undefined;
  }

  return Object.prototype.hasOwnProperty.call(token, '$value') ? token.$value : token.value;
}

function toCssFontWeight(value) {
  if (typeof value === 'number') {
    return String(value);
  }

  if (typeof value !== 'string') {
    return null;
  }

  const match = value.match(/\b(100|200|300|400|500|600|700|800|900)\b/);
  return match ? match[1] : null;
}

function toCssFontStyle(value) {
  if (typeof value !== 'string') {
    return null;
  }

  if (/\bitalic\b/i.test(value)) {
    return 'italic';
  }

  if (/\boblique\b/i.test(value)) {
    return 'oblique';
  }

  return null;
}

function typographyDerivedLines(sourcePath) {
  const typeBase = readJson(TOKEN_SOURCES.typeBase);
  const typography = readJson(sourcePath).typo || {};
  const numericProperties = ['size', 'line-height'];
  const lines = [];

  Object.entries(typography).forEach(([variant, properties]) => {
    numericProperties.forEach((property) => {
      const token = properties?.[property];

      if (!token || typeof token !== 'object') {
        return;
      }

      const rawValue = tokenValue(token);
      const numberValue = toCssNumber(resolveDtcgValue(rawValue, typeBase));

      if (numberValue) {
        lines.push(`--typo-${toKebab(variant)}-${property}-n: ${numberValue};`);
      }
    });

    const weightValue = resolveDtcgValue(tokenValue(properties?.weight), typeBase);
    const fontWeight = toCssFontWeight(weightValue);
    const fontStyle = toCssFontStyle(weightValue);

    if (fontWeight) {
      lines.push(`--typo-${toKebab(variant)}-weight-n: ${fontWeight};`);
    }

    if (fontStyle) {
      lines.push(`--typo-${toKebab(variant)}-font-style: ${fontStyle};`);
    }
  });

  return lines;
}

function addTypographyDerivedVariables(fileName, sourcePath) {
  const selector = readCssSelector(fileName);
  const lines = appendUniqueDeclarationLines(readCssDeclarationLines(fileName), typographyDerivedLines(sourcePath));

  writeDistCss(fileName, outputBlock(lines, selector));
}

function isDtcgTokenNode(node) {
  return (
    node &&
    typeof node === 'object' &&
    (Object.prototype.hasOwnProperty.call(node, '$value') || Object.prototype.hasOwnProperty.call(node, 'value'))
  );
}

function flattenDtcgTokenEntries(node, prefix = []) {
  if (isDtcgTokenNode(node)) {
    return [
      {
        path: prefix.map(toKebab).filter(Boolean),
        value: tokenValue(node),
      },
    ];
  }

  if (!node || typeof node !== 'object') {
    return [];
  }

  return Object.entries(node).flatMap(([key, value]) => {
    if (key.startsWith('$')) {
      return [];
    }

    return flattenDtcgTokenEntries(value, [...prefix, key]);
  });
}

function cssVariableNames(tokenRoot, { color = false } = {}) {
  return flattenDtcgTokenEntries(tokenRoot).map(({ path: tokenPath }) => {
    const parts = color && tokenPath[0] !== 'color' ? ['color', ...tokenPath] : tokenPath;
    return `--${parts.join('-')}`;
  });
}

function writeTokenTypes() {
  const colorTokens = [
    TOKEN_SOURCES.colorBase,
    TOKEN_SOURCES.colorLight,
    TOKEN_SOURCES.colorDark,
  ].flatMap((source) => cssVariableNames(readJson(source), { color: true }));
  const spaceTokens = [
    TOKEN_SOURCES.spaceBase,
    TOKEN_SOURCES.spaceDesktop,
    TOKEN_SOURCES.spaceLaptop,
    TOKEN_SOURCES.spaceTablet,
    TOKEN_SOURCES.spaceMobile,
  ].flatMap((source) => cssVariableNames(readJson(source)));
  const typographyTokens = [
    TOKEN_SOURCES.typeBase,
    TOKEN_SOURCES.typeDesktop,
    TOKEN_SOURCES.typeLaptop,
    TOKEN_SOURCES.typeTablet,
    TOKEN_SOURCES.typeMobile,
  ].flatMap((source) => cssVariableNames(readJson(source)));
  const tailwindColorNames = [TOKEN_SOURCES.colorBase, TOKEN_SOURCES.colorLight]
    .flatMap((source) => cssVariableNames(readJson(source), { color: true }))
    .filter((name) => name.startsWith('--color-'))
    .map((name) => name.slice('--color-'.length));
  const tailwindSpacingNames = [TOKEN_SOURCES.spaceBase, TOKEN_SOURCES.spaceDesktop]
    .flatMap((source) => cssVariableNames(readJson(source)))
    .filter((name) => name.startsWith('--space-'))
    .map((name) => `space-${name.slice('--space-'.length)}`);
  const typographyVariants = Object.keys(readJson(TOKEN_SOURCES.typeDesktop).typo || {})
    .map(toKebab)
    .sort();
  const outputPath = path.join(DIST_DIR, 'types', 'tokens.d.ts');

  fs.mkdirSync(path.dirname(outputPath), { recursive: true });

  const unionType = (name, values) => {
    const uniqueValues = [...new Set(values)].sort();
    return `export type ${name} =\n${uniqueValues.map((value) => `  | ${JSON.stringify(value)}`).join('\n')};`;
  };

  fs.writeFileSync(
    outputPath,
    [
      '// Generated from tokens/. Do not edit directly.',
      unionType('ColorToken', colorTokens),
      unionType('SpaceToken', spaceTokens),
      unionType('TypographyToken', typographyTokens),
      unionType('TypographyVariant', typographyVariants),
      unionType('TailwindColorName', tailwindColorNames),
      unionType('TailwindSpacingName', tailwindSpacingNames),
      'export type TypographyClass = `ds-text--${TypographyVariant}`;',
      'export type TokenName = ColorToken | SpaceToken | TypographyToken;',
      "type TailwindColorUtility = 'accent' | 'bg' | 'border' | 'caret' | 'decoration' | 'divide' | 'fill' | 'outline' | 'ring' | 'stroke' | 'text';",
      "type TailwindSpacingUtility = 'gap' | 'gap-x' | 'gap-y' | 'h' | 'max-h' | 'max-w' | 'min-h' | 'min-w' | 'm' | 'mb' | 'me' | 'ml' | 'mr' | 'ms' | 'mt' | 'mx' | 'my' | 'p' | 'pb' | 'pbe' | 'pbs' | 'pe' | 'pl' | 'pr' | 'ps' | 'pt' | 'px' | 'py' | 'size' | 'w';",
      'export type TailwindBgClass = `bg-${TailwindColorName}`;',
      'export type TailwindBorderClass = `border-${TailwindColorName}`;',
      'export type TailwindTextClass = `text-${TailwindColorName}`;',
      'export type TailwindColorClass = `${TailwindColorUtility}-${TailwindColorName}`;',
      'export type TailwindSpacingClass = `${TailwindSpacingUtility}-${TailwindSpacingName}`;',
      'export type TailwindTokenClass = TailwindColorClass | TailwindSpacingClass;',
      '',
    ].join('\n\n')
  );
}

function spaceCoreDynamicLines() {
  const spaceBase = readJson(TOKEN_SOURCES.spaceBase);
  const lines = [
    '--ds-space-rpx: var(--rpx, 1px);',
    '--ds-space-rvw: var(--rvw, var(--ds-space-rpx));',
  ];

  flattenDtcgTokenEntries(spaceBase).forEach((token) => {
    const numberValue = toCssNumber(resolveDtcgValue(token.value, spaceBase));

    if (numberValue === null) {
      return;
    }

    const name = `--${token.path.join('-')}`;

    lines.push(`${name}-n: ${numberValue};`);
    lines.push(`${name}: ${numberValue}px;`);
    lines.push(`${name}: min(calc(var(${name}-n) * var(--ds-space-rvw)), calc(var(${name}-n) * var(--ds-space-rpx)));`);
  });

  return lines;
}

function writeSpaceCoreDynamicCss() {
  writeDistCss('tokens.space.core.css', outputBlock(spaceCoreDynamicLines(), ':root'));
}

function writeSpaceTailwindCss({ fileName = 'space.tailwind.css', includeLaptop = false } = {}) {
  const core = readCssDeclarationLines('tokens.space.core.css');
  const mobile = readCssDeclarationLines('tokens.space.mobile.css');
  const tablet = readCssDeclarationLines('tokens.space.tablet.css');
  const laptop = includeLaptop ? readCssDeclarationLines('tokens.space.laptop.css') : null;
  const desktop = readCssDeclarationLines('tokens.space.desktop.css');
  const laptopVariant = includeLaptop
    ? `

  @variant laptop {
${indentLines(laptop, 4)}
  }`
    : '';
  const scaleBlocks = [
    outputBlock(mobile, ':root[data-space-scale="mobile"]'),
    outputBlock(tablet, ':root[data-space-scale="tablet"]'),
    ...(includeLaptop ? [outputBlock(laptop, ':root[data-space-scale="laptop"]')] : []),
    outputBlock(desktop, ':root[data-space-scale="desktop"]'),
  ];

  writeDistCss(
    fileName,
    [
      `:root {
${indentLines(core, 2)}
${indentLines(mobile, 2)}

  @variant tablet {
${indentLines(tablet, 4)}
  }${laptopVariant}

  @variant desktop {
${indentLines(desktop, 4)}
  }
}`,
      ...scaleBlocks,
    ].join('\n\n')
  );
}

function writeSpaceBundleCss({ fileName = 'space.css', tailwindFileName = 'space.tailwind.css' } = {}) {
  const spaceCss = readDistCss(tailwindFileName);

  writeDistCss(fileName, spaceCss);
  writeDistCss(tailwindFileName, spaceCss);
}

function typographyVariants({ includeLaptop = false } = {}) {
  const tokenSets = [
    readJson(TOKEN_SOURCES.typeMobile).typo || {},
    readJson(TOKEN_SOURCES.typeTablet).typo || {},
    ...(includeLaptop ? [readJson(TOKEN_SOURCES.typeLaptop).typo || {}] : []),
    readJson(TOKEN_SOURCES.typeDesktop).typo || {},
  ];
  const desktop = tokenSets[tokenSets.length - 1];

  return Object.keys(desktop).map((variant) => ({
    name: toKebab(variant),
    hasLineHeight: tokenSets.every((tokens) => Boolean(tokens[variant]?.['line-height'])),
  }));
}

function writeTypographyTailwindCss({ fileName = 'typography.tailwind.css', includeLaptop = false } = {}) {
  const mobile = readCssDeclarationLines('tokens.typography.mobile.css');
  const tablet = readCssDeclarationLines('tokens.typography.tablet.css');
  const laptop = includeLaptop ? readCssDeclarationLines('tokens.typography.laptop.css') : null;
  const desktop = readCssDeclarationLines('tokens.typography.desktop.css');
  const laptopVariant = includeLaptop
    ? `

  @variant laptop {
${indentLines(laptop, 4)}
  }`
    : '';
  const scaleBlocks = [
    outputBlock(mobile, ':root[data-type-scale="mobile"]'),
    outputBlock(tablet, ':root[data-type-scale="tablet"]'),
    ...(includeLaptop ? [outputBlock(laptop, ':root[data-type-scale="laptop"]')] : []),
    outputBlock(desktop, ':root[data-type-scale="desktop"]'),
  ];

  writeDistCss(
    fileName,
    [
      `:root {
${indentLines(mobile, 2)}

  @variant tablet {
${indentLines(tablet, 4)}
  }${laptopVariant}

  @variant desktop {
${indentLines(desktop, 4)}
  }
}`,
      ...scaleBlocks,
    ].join('\n\n')
  );
}

function writeTypographyUtilitiesCss({ fileName = 'typography.utilities.css', includeLaptop = false } = {}) {
  const variantBlocks = typographyVariants({ includeLaptop }).map(({ name, hasLineHeight }) => {
    const lineHeightLines = hasLineHeight
      ? `  --ds-text-line-height-n: var(--typo-${name}-line-height-n);
  --ds-text-line-height-vw: calc(var(--ds-text-line-height-n) * var(--ds-text-rvw));
  --ds-text-line-height-px: calc(var(--ds-text-line-height-n) * var(--ds-text-rpx));
  line-height: var(--typo-${name}-line-height, normal);
  line-height: min(var(--ds-text-line-height-vw), var(--ds-text-line-height-px));`
      : `  line-height: var(--typo-${name}-line-height, normal);`;

    return `.ds-text--${name} {
  --ds-text-size-n: var(--typo-${name}-size-n);
  --ds-text-size-vw: calc(var(--ds-text-size-n) * var(--ds-text-rvw));
  --ds-text-size-px: calc(var(--ds-text-size-n) * var(--ds-text-rpx));
  font-size: var(--typo-${name}-size);
  font-size: min(var(--ds-text-size-vw), var(--ds-text-size-px));
  font-family: var(--ds-text-font-family, var(--typo-${name}-family, var(--font-family-museo, "Museo Sans"))), Arial, sans-serif;
  font-weight: var(--typo-${name}-weight-n, var(--typo-${name}-weight));
  font-style: var(--typo-${name}-font-style, normal);
${lineHeightLines}
  letter-spacing: var(--typo-${name}-letter-spacing, 0);
}`;
  });

  writeDistCss(
    fileName,
    [
      `.ds-text {
  --ds-text-rpx: var(--rpx, 1px);
  --ds-text-rvw: var(--rvw, var(--ds-text-rpx));
  margin: 0;
  font-family: var(--ds-text-font-family, var(--font-family-museo, "Museo Sans")), Arial, sans-serif;
}`,
      ...variantBlocks,
      `.ds-text--family-museo {
  --ds-text-font-family: var(--font-family-museo, "Museo Sans");
}`,
      `.ds-text--family-accent {
  --ds-text-font-family: var(--font-family-accent, "Love Ya Like A Sister");
}`,
    ].join('\n\n')
  );
}

function writeTypographyBundleCss({
  fileName = 'typography.css',
  tailwindFileName = 'typography.tailwind.css',
  utilitiesFileName = 'typography.utilities.css',
} = {}) {
  const variantDrivenCss = `${readDistCss(tailwindFileName)}\n\n${readDistCss(utilitiesFileName)}`;

  writeDistCss(
    fileName,
    variantDrivenCss
  );

  writeDistCss(
    tailwindFileName,
    variantDrivenCss
  );
}

function bundleSemanticColorCss() {
  const coreCss = readDistCss('tokens.css');
  const lightCss = readDistCss('tokens.light.css');
  const darkCss = readDistCss('tokens.dark.css');
  const semanticCss = `${lightCss}\n\n${darkCss}`;

  writeDistCss('tokens.semantic.css', semanticCss);
  writeDistCss('tokens.css', `${coreCss}\n\n${semanticCss}`);
}

async function run() {
  fs.rmSync(TEMP_DIR, { recursive: true, force: true });
  fs.mkdirSync(TEMP_DIR, { recursive: true });

  const normalized = writeNormalizedTokens(TEMP_DIR);

  try {
    cleanOutput();
    registerHooks();

    await build({
      source: [normalized.colorBase, normalized.typeBase],
      platforms: {
        css: {
          transformGroup: 'flience/css',
          buildPath: 'dist/css/',
          files: [
            cssFile('tokens.css', 'flience/css-core-variables', {
              selector: ':root',
            }),
          ],
        },
      },
    });

    await build(
      getSemanticConfig({
        name: 'light',
        include: [normalized.colorBase, normalized.typeBase],
        source: [normalized.colorLight],
        selector: ':root, :root[data-theme="light"]',
        cssDestination: 'tokens.light.css',
      })
    );

    await build(
      getSemanticConfig({
        name: 'dark',
        include: [normalized.colorBase, normalized.typeBase],
        source: [normalized.colorDark],
        selector: ':root[data-theme="dark"]',
        cssDestination: 'tokens.dark.css',
      })
    );

    bundleSemanticColorCss();

    await build({
      source: [normalized.spaceBase],
      platforms: {
        css: {
          transformGroup: 'flience/css',
          buildPath: 'dist/css/',
          files: [
            cssFile('tokens.space.core.css', 'flience/css-core-variables', {
              selector: ':root',
            }),
          ],
        },
        scss: {
          transformGroup: 'flience/scss',
          buildPath: 'dist/scss/',
          files: [
            {
              destination: '_variables_space_core.scss',
              format: 'flience/scss-variables',
              options: {
                sourceFiles: [normalized.spaceBase],
              },
            },
          ],
        },
      },
    });

    writeSpaceCoreDynamicCss();

    await build(
      getSemanticConfig({
        name: 'space_desktop',
        include: [normalized.spaceBase],
        source: [normalized.spaceDesktop],
        selector: ':root, :root[data-space-scale="desktop"]',
        cssDestination: 'tokens.space.desktop.css',
      })
    );

    await build(
      getSemanticConfig({
        name: 'space_tablet',
        include: [normalized.spaceBase],
        source: [normalized.spaceTablet],
        selector: ':root[data-space-scale="tablet"]',
        cssDestination: 'tokens.space.tablet.css',
      })
    );

    await build(
      getSemanticConfig({
        name: 'space_laptop',
        include: [normalized.spaceBase],
        source: [normalized.spaceLaptop],
        selector: ':root[data-space-scale="laptop"]',
        cssDestination: 'tokens.space.laptop.css',
      })
    );

    await build(
      getSemanticConfig({
        name: 'space_mobile',
        include: [normalized.spaceBase],
        source: [normalized.spaceMobile],
        selector: ':root[data-space-scale="mobile"]',
        cssDestination: 'tokens.space.mobile.css',
      })
    );

    writeSpaceTailwindCss();
    writeSpaceBundleCss();
    writeSpaceTailwindCss({ fileName: 'space.with-laptop.tailwind.css', includeLaptop: true });
    writeSpaceBundleCss({ fileName: 'space.with-laptop.css', tailwindFileName: 'space.with-laptop.tailwind.css' });

    await build(
      getSemanticConfig({
        name: 'typography_desktop',
        include: [normalized.typeBase],
        source: [normalized.typeDesktop],
        selector: ':root, :root[data-type-scale="desktop"]',
        cssDestination: 'tokens.typography.desktop.css',
      })
    );

    await build(
      getSemanticConfig({
        name: 'typography_tablet',
        include: [normalized.typeBase],
        source: [normalized.typeTablet],
        selector: ':root[data-type-scale="tablet"]',
        cssDestination: 'tokens.typography.tablet.css',
      })
    );

    await build(
      getSemanticConfig({
        name: 'typography_laptop',
        include: [normalized.typeBase],
        source: [normalized.typeLaptop],
        selector: ':root[data-type-scale="laptop"]',
        cssDestination: 'tokens.typography.laptop.css',
      })
    );

    await build(
      getSemanticConfig({
        name: 'typography_mobile',
        include: [normalized.typeBase],
        source: [normalized.typeMobile],
        selector: ':root[data-type-scale="mobile"]',
        cssDestination: 'tokens.typography.mobile.css',
      })
    );

    addTypographyDerivedVariables('tokens.typography.mobile.css', TOKEN_SOURCES.typeMobile);
    addTypographyDerivedVariables('tokens.typography.tablet.css', TOKEN_SOURCES.typeTablet);
    addTypographyDerivedVariables('tokens.typography.laptop.css', TOKEN_SOURCES.typeLaptop);
    addTypographyDerivedVariables('tokens.typography.desktop.css', TOKEN_SOURCES.typeDesktop);

    writeTypographyTailwindCss();
    writeTypographyUtilitiesCss();
    writeTypographyBundleCss();
    writeTypographyTailwindCss({ fileName: 'typography.with-laptop.tailwind.css', includeLaptop: true });
    writeTypographyUtilitiesCss({ fileName: 'typography.with-laptop.utilities.css', includeLaptop: true });
    writeTypographyBundleCss({
      fileName: 'typography.with-laptop.css',
      tailwindFileName: 'typography.with-laptop.tailwind.css',
      utilitiesFileName: 'typography.with-laptop.utilities.css',
    });

    await build({
      include: [normalized.colorBase, normalized.typeBase, normalized.spaceBase],
      source: [normalized.colorLight, normalized.typeDesktop, normalized.spaceDesktop],
      platforms: {
        css: {
          transformGroup: 'flience/css',
          buildPath: 'dist/css/',
          files: [
            cssFile('tokens.tailwind.css', 'flience/css-tailwind-theme', {
              selector: '@theme',
            }),
          ],
        },
      },
    });

    writeTokenTypes();
  } finally {
    fs.rmSync(TEMP_DIR, { recursive: true, force: true });
  }
}

run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
