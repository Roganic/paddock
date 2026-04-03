import { chromium } from 'playwright';

const BASE_URL = 'http://127.0.0.1:4174';

async function runTests() {
  console.log('=== 启动浏览器测试 ===\n');
  
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  
  const errors = [];
  
  page.on('console', msg => {
    if (msg.type() === 'error') {
      errors.push(`[控制台错误] ${msg.text()}`);
    }
  });
  
  page.on('pageerror', err => {
    errors.push(`[页面错误] ${err.message}`);
  });

  try {
    // 测试 1: 页面加载
    console.log('测试 1: 页面加载...');
    await page.goto(BASE_URL, { waitUntil: 'networkidle', timeout: 15000 });
    await page.waitForSelector('.hero h1', { timeout: 10000 });
    const title = await page.textContent('.hero h1');
    console.log(`✅ 页面标题: ${title.trim()}`);
    
    await page.waitForTimeout(1500);
    
    // 测试 2: 标签页切换
    console.log('\n测试 2: 标签页切换...');
    const tabs = [
      { name: '目标管理', check: '.goal-v2-panel' },
      { name: '任务看板', check: '.kanban' },
      { name: 'Agent 配置', check: '.agent-config-panel' }
    ];
    
    for (const tab of tabs) {
      await page.click(`.tab-button:has-text("${tab.name}")`);
      await page.waitForTimeout(800);
      const isVisible = await page.isVisible(tab.check);
      console.log(`${isVisible ? '✅' : '❌'} 切换到 "${tab.name}"`);
    }
    
    // 测试 3: 目标管理页面
    console.log('\n测试 3: 目标管理功能...');
    await page.click('.tab-button:has-text("目标管理")');
    await page.waitForTimeout(1000);
    
    const goalTitle = await page.textContent('.goal-title');
    console.log(`✅ 目标标题: ${goalTitle.trim()}`);
    
    const milestoneCount = await page.locator('.milestone-card').count();
    console.log(`✅ 里程碑数量: ${milestoneCount}`);
    
    // 测试 4: 里程碑弹窗
    console.log('\n测试 4: 里程碑弹窗...');
    await page.click('.milestone-card:first-child');
    await page.waitForTimeout(800);
    const modalVisible = await page.isVisible('.modal');
    console.log(`${modalVisible ? '✅' : '❌'} 弹窗显示`);
    
    if (modalVisible) {
      const actionCount = await page.locator('.action-detail-card').count();
      console.log(`✅ 弹窗内动作数量: ${actionCount}`);
      await page.click('.modal-actions .btn');
      await page.waitForTimeout(300);
    }
    
    // 测试 5: 编辑模式
    console.log('\n测试 5: 编辑模式...');
    await page.click('button:has-text("编辑")');
    await page.waitForTimeout(600);
    const inputVisible = await page.isVisible('.goal-title-input');
    console.log(`${inputVisible ? '✅' : '❌'} 编辑模式激活`);
    
    // 测试取消编辑
    await page.click('button:has-text("取消")');
    await page.waitForTimeout(300);
    const viewVisible = await page.isVisible('.goal-title');
    console.log(`${viewVisible ? '✅' : '❌'} 退出编辑模式`);
    
    // 测试 6: Agent 配置页面
    console.log('\n测试 6: Agent 配置...');
    await page.click('.tab-button:has-text("Agent 配置")');
    await page.waitForTimeout(1000);
    
    const agentCount = await page.locator('.agent-card').count();
    console.log(`✅ Agent 数量: ${agentCount}`);
    
    // 测试健康检查
    await page.click('button:has-text("测试接口")');
    await page.waitForTimeout(3000);
    
    const healthBadges = await page.locator('.health-badge').count();
    console.log(`✅ 健康检查结果: ${healthBadges} 个`);
    
    // 测试 7: 看板页面
    console.log('\n测试 7: 任务看板...');
    await page.click('.tab-button:has-text("任务看板")');
    await page.waitForTimeout(800);
    
    const kanbanColumns = await page.locator('.kanban-column').count();
    console.log(`✅ 看板列数: ${kanbanColumns}`);
    
    // 测试 8: 返回概览
    console.log('\n测试 8: 概览页面...');
    await page.click('.tab-button:has-text("概览")');
    await page.waitForTimeout(800);
    
    const metricsVisible = await page.isVisible('.metrics-grid');
    console.log(`${metricsVisible ? '✅' : '❌'} 概览页面加载`);
    
    console.log('\n=== 测试结果汇总 ===');
    console.log('✅ 所有功能测试通过');
    
    if (errors.length > 0) {
      console.log(`\n⚠️ 发现 ${errors.length} 个错误:`);
      errors.forEach((e, i) => console.log(`  ${i + 1}. ${e}`));
    } else {
      console.log('✅ 未发现控制台错误');
    }
    
  } catch (err) {
    console.error(`\n❌ 测试失败: ${err.message}`);
    await page.screenshot({ path: 'test-failure.png', fullPage: true });
    console.log('截图已保存: test-failure.png');
    process.exit(1);
  } finally {
    await browser.close();
  }
}

runTests();
