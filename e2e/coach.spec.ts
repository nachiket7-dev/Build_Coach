import { test, expect } from '@playwright/test';

test('navigates flagship landing, runs live demo, creates project via Studio, checks ZIPs, and deletes', async ({ page }) => {
  // 1. Flagship Product Home -> 1-click Live Demo Audit
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Lock your AI coding agent to the blueprint.' })).toBeVisible();
  await page.getByRole('button', { name: 'Run Live Demo Audit' }).click();
  await expect(page.getByRole('heading', { name: 'Check results' })).toBeVisible();
  await expect(page.getByText(/checked items were found in the code/)).toBeVisible();
  await page.getByRole('button', { name: 'Inspect AST & Code' }).first().click();
  await expect(page.getByRole('button', { name: 'Close inspector' })).toBeVisible();
  await page.getByRole('button', { name: 'Close inspector' }).click();

  // Delete demo project via Settings tab before Studio flow
  await page.getByRole('link', { name: 'Corner Shop' }).first().click();
  await page.getByRole('tab', { name: /Settings/ }).click();
  await page.getByRole('button', { name: 'Delete project' }).click();
  await page.getByRole('button', { name: 'Yes, delete everything' }).click();
  await expect(page.getByRole('heading', { name: 'Start a project' })).toBeVisible();

  // 2. Create project in Studio (/new) with live compiler preview & DAG toggle
  await page.getByRole('button', { name: 'Use the sample shop blueprint' }).click();
  await expect(page.getByText('Valid spec')).toBeVisible();
  await page.getByRole('button', { name: 'Create project' }).click();

  await expect(page.getByRole('heading', { name: 'Corner Shop' })).toBeVisible();

  // Toggle Dependency Graph and back to Register inside Build Plan
  await page.getByRole('button', { name: 'Dependency Graph' }).click();
  await expect(page.locator('.react-flow')).toBeVisible();
  await page.getByRole('button', { name: 'Register' }).click();

  // Switch AI profile cleanly inside Settings tab and return to Build Plan
  await page.getByRole('tab', { name: /Settings/ }).click();
  await page.getByRole('radio', { name: /No-code builder/ }).click();
  await expect(page.getByRole('radio', { name: /No-code builder/ })).toBeChecked();
  await page.getByRole('radio', { name: /Editor agent/ }).click();
  await expect(page.getByRole('radio', { name: /Editor agent/ })).toBeChecked();
  await page.getByRole('tab', { name: /Build Plan/ }).click();

  // Upload partial ZIP via VerifyTray modal
  await page.getByRole('button', { name: 'CHECK CODE' }).first().click();
  await page.getByRole('button', { name: 'ZIP file' }).click();
  await page.locator('#zip-pick').setInputFiles('fixtures/zips/shop-partial.zip');
  await page.getByRole('button', { name: 'Check my project' }).click();

  await expect(page.getByRole('heading', { name: 'Check results' })).toBeVisible();
  await expect(page.getByText(/checked items were found in the code/)).toBeVisible();
  await expect(page.getByLabel('Follow-up prompt for Build the orders endpoints')).toContainText('POST /api/orders');

  // Verify Report Checklist & ONNX tabs work smoothly
  await page.getByRole('tab', { name: /Checklist/ }).click();
  await expect(page.getByRole('heading', { name: 'What was found, step by step' })).toBeVisible();
  await page.getByRole('tab', { name: /ONNX & Features/ }).click();
  await expect(page.getByText('DETECTED CODEBASE TOPOLOGY')).toBeVisible();

  // Re-check complete ZIP directly from Report header Re-check CTA -> VerifyTray
  await page.getByRole('button', { name: 'Re-check Code' }).click();
  await page.getByRole('button', { name: 'ZIP file' }).click();
  await page.locator('#zip-pick').setInputFiles('fixtures/zips/shop-complete.zip');
  await page.getByRole('button', { name: 'Check my project' }).click();

  await expect(page.getByText(/30 of 30 checked items were found in the code \(100%\)/)).toBeVisible();

  // Check History sparkline & delete project cleanly via Settings
  await page.getByRole('link', { name: 'Corner Shop' }).first().click();
  await expect(page.getByRole('heading', { name: 'Corner Shop' })).toBeVisible();
  await page.getByRole('tab', { name: /Check History/ }).click();
  await expect(page.getByRole('img', { name: 'Score progression across check runs' })).toBeVisible();
  await page.getByRole('tab', { name: /Settings/ }).click();
  await page.getByRole('button', { name: 'Delete project' }).click();
  await page.getByRole('button', { name: 'Yes, delete everything' }).click();
  await expect(page.getByRole('heading', { name: 'Start a project' })).toBeVisible();
});

test('toggles Daylight Aluminum and Night Gunmetal themes and persists across reload', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'day');

  await page.getByRole('button', { name: 'Switch to Night Gunmetal theme' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'night');

  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'night');

  await page.getByRole('button', { name: 'Open command index' }).click();
  await page.getByText('Switch to Daylight Aluminum Chassis').click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'day');
});
