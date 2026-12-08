const evidence = {task: 'Boot maintenance verification', browserNewContext: typeof browser.newContext, contextNewPage: typeof context.newPage};
try {
  const isolated = await browser.newContext({serviceWorkers: 'block'});
  evidence.isolatedContextCreated = true;
  await isolated.close();
  evidence.isolatedContextClosed = true;
} catch (error) {
  evidence.isolatedContextCreated = false;
  evidence.error = String(error).slice(0, 1600);
}
await page.close();
evidence.scratchPageClosed = true;
return evidence;
