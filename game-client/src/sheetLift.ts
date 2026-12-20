/* Decide when the sheet opens. revealMobileSelection measures the visible
 * area and passes it to sheetRevealPan after layout. */
export function opensNow(open: boolean, was: boolean, mobile: boolean): boolean {
  return open && !was && mobile;
}
