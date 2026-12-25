import { t } from '../../localization/runtime';
import type { GalacticHeroProgress } from '../../packages/shared-core/src/util/heroSkillPreset';
import { skillRingFeedback } from './arsenalSkillRing';
import { arsenalSkillName, skillInfoHtml } from './arsenalSkills';
import { esc } from './format';

interface SkillView {
  busy?: boolean;
  heroProgress?: GalacticHeroProgress;
  presetBusy?: boolean;
  presetFailed?: boolean;
}

interface DialogHost {
  state(): SkillView;
  focusRoot(): HTMLElement;
  equip(id: string): void;
  changeSlot(index: number): void;
}

export function createSkillDialog(host: DialogHost, ownerKey?: () => string) {
  const feedback = skillRingFeedback();
  let opened: { dialog: HTMLDialogElement; id: string; trigger: string; html: string } | undefined;

  // Observe only the foreground. A rank gained while reading another skill
  // should still animate when the player returns to the grid.
  function watch(view: SkillView) {
    // The economy and hero reads can finish in either order. The last one
    // rebuilds the grid, so don't consume a promotion on its transient copy.
    if (ownerKey && view.heroProgress && !view.busy && !view.presetBusy && !view.presetFailed) {
      feedback.watch(ownerKey(), opened?.dialog ?? host.focusRoot());
    } else feedback.reset();
  }

  function close() {
    if (!opened) return;
    const { dialog, trigger } = opened;
    opened = undefined;
    dialog.close();
    dialog.remove();
    host.focusRoot().querySelector<HTMLElement>(trigger)?.focus({ preventScroll: true });
    watch(host.state());
  }

  function refresh(view: SkillView) {
    if (!opened) return watch(view);
    const { dialog, id } = opened;
    const action = dialog.querySelector<HTMLButtonElement>('[data-skill-action]');
    if (action) action.disabled = !!(view.presetBusy || view.presetFailed);
    const body = dialog.querySelector<HTMLElement>('.ar-skill-copy')!;
    const html = skillInfoHtml(id, view.heroProgress);
    if (opened.html !== html) {
      opened.html = html;
      const expanded = !!body.querySelector('details[open]');
      const focused = document.activeElement === body.querySelector('summary');
      const top = body.scrollTop;
      body.innerHTML = html;
      const details = body.querySelector('details');
      if (details) details.open = expanded;
      if (focused) body.querySelector('summary')?.focus({ preventScroll: true });
      body.scrollTop = top;
    }
    watch(view);
  }

  function show(el: HTMLElement) {
    const { arSkillInfo: id, arSkillPick, arSkillSlot } = el.dataset;
    if (!id || opened) return;
    const view = host.state();
    const html = skillInfoHtml(id, view.heroProgress);
    if (!html) return;
    const dialog = document.createElement('dialog');
    dialog.className = 'ar-skill-dialog';
    dialog.setAttribute('aria-labelledby', 'ar-skill-title');
    const action = arSkillPick !== undefined ? t('hero.slot.equip') : arSkillSlot !== undefined ? t('arsenal.skills.change') : '';
    dialog.innerHTML = `<div class="ar-skill-top"><h3 id="ar-skill-title">${esc(arsenalSkillName(id))}</h3><button type="button" class="btn-x" autofocus aria-label="${esc(t('arsenal.close'))}">✕</button></div><div class="ar-skill-copy" tabindex="0">${html}</div>` +
      (action ? `<button type="button" class="btn-main" data-skill-action>${esc(action)}</button>` : '');

    // A server refresh may replace the original button while its dialog is open.
    const trigger = arSkillSlot !== undefined ? `[data-ar-skill-slot="${CSS.escape(arSkillSlot)}"]`
      : arSkillPick !== undefined ? `[data-ar-skill-pick="${CSS.escape(id)}"]`
      : (el.classList.contains('ar-fixed-skill') ? '.ar-fixed-skill' : '') + `[data-ar-skill-info="${CSS.escape(id)}"]`;
    opened = { dialog, id, trigger, html };
    dialog.querySelector('.btn-x')!.addEventListener('click', close);
    dialog.addEventListener('cancel', ev => { ev.preventDefault(); close(); });
    dialog.addEventListener('click', ev => {
      if (ev.target !== dialog) return;
      const box = dialog.getBoundingClientRect();
      if (ev.clientX < box.left || ev.clientX > box.right || ev.clientY < box.top || ev.clientY > box.bottom) close();
    });
    const button = dialog.querySelector<HTMLButtonElement>('[data-skill-action]');
    if (button) {
      button.disabled = !!(view.presetBusy || view.presetFailed);
      button.addEventListener('click', () => {
        close();
        if (arSkillPick !== undefined) host.equip(arSkillPick);
        else if (arSkillSlot !== undefined) host.changeSlot(Number(arSkillSlot));
      });
    }
    document.body.append(dialog);
    dialog.showModal();
    watch(view);
  }

  function forget() {
    close();
    feedback.reset();
  }

  return { show, close, refresh, forget, isOpen: () => !!opened };
}
