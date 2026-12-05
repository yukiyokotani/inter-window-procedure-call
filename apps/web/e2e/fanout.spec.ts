import {
  connected,
  count,
  expect,
  openPopup,
  test,
  TRANSPORTS
} from './fixtures';

for (const t of TRANSPORTS) {
  test(`fanout / ${t}: broadcast reaches every child`, async ({ page }) => {
    await page.goto(`/fanout/${t}/`);
    const open = () =>
      openPopup(page, () =>
        page.getByRole('button', { name: 'Open another child' }).click()
      );
    const a = await open();
    await connected(a);
    const b = await open();
    await connected(b);
    const c = await open();
    await connected(c);

    const broadcast = page.getByRole('button', {
      name: 'Broadcast +1 to ALL children'
    });
    await broadcast.click();
    for (const w of [a, b, c]) await expect(count(w)).toHaveText('1');
    await broadcast.click();
    for (const w of [a, b, c]) await expect(count(w)).toHaveText('2');
  });
}
