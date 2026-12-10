// APKs start fullscreen. Keep safe insets when Android temporarily shows its bars.
/** Near the page's darkest background stop (#01040a, game-client/build.mjs `body`). A
 *  framework colour reference, because windowBackground takes a reference, not a literal. */
export const BAR_BACKGROUND = '@android:color/black';

/** Drop `viewport-fit=cover` from the page's viewport meta; throws if the tag is gone. */
export function dropViewportCover(html) {
  const meta = /<meta name="viewport" content="([^"]*)">/;
  const found = html.match(meta);
  if (!found) throw new Error('system-bars: no <meta name="viewport"> in the packaged page');
  const content = found[1]
    .split(',')
    .map((part) => part.trim())
    .filter((part) => part !== 'viewport-fit=cover')
    .join(',');
  return html.replace(meta, `<meta name="viewport" content="${content}">`);
}

/** Insert the bundled fullscreen listener and preserve the native inset policy. */
export function fullscreenPage(html) {
  const page = dropViewportCover(html);
  const tag = '<script src="fullscreen-resume.js" defer></script>';
  if (page.includes(tag)) return page;
  if (!page.includes('</head>')) throw new Error('Missing head in the packaged game page');
  return page.replace('</head>', tag + '</head>');
}

/** Light status/navigation icons: the strip under them is the page's night colour. */
export function darkSystemBars(configJson) {
  const config = JSON.parse(configJson);
  config.plugins = { ...config.plugins, SystemBars: { ...config.plugins?.SystemBars, style: 'DARK', hidden: true } };
  return JSON.stringify(config, null, 2) + '\n';
}

/** Paint the strip behind the system bars in the page's colour instead of the theme's white. */
export function nightWindowBackground(stylesXml) {
  const open = '<style name="AppTheme.NoActionBar"';
  const at = stylesXml.indexOf(open);
  if (at < 0) throw new Error('system-bars: no AppTheme.NoActionBar in styles.xml');
  const end = stylesXml.indexOf('</style>', at);
  const body = stylesXml.slice(at, end);
  const item = `<item name="android:windowBackground">${BAR_BACKGROUND}</item>`;
  if (body.includes('android:windowBackground')) {
    return (
      stylesXml.slice(0, at) +
      body.replace(/<item name="android:windowBackground">[^<]*<\/item>/, item) +
      stylesXml.slice(end)
    );
  }
  return stylesXml.slice(0, end) + `    ${item}\n    ` + stylesXml.slice(end);
}
