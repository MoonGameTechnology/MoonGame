// Что вырезается из страниц для игроков (`build.mjs`).

/** Игроцкая сборка: убрать каждую ограду <!--dev-only--> … <!--/dev-only-->. Парный JS уже
 *  вырезан define'ом `__PLAYER_BUILD__`, поэтому ни один обработчик не смотрит в дыру. */
export const stripDevMarkup = (html) =>
  html.replace(/<!--dev-only-->[\s\S]*?<!--\/dev-only-->/g, '');
