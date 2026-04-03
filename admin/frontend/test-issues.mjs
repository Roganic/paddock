import { chromium } from 'playwright';

const BASE_URL = 'http://127.0.0.1:4174';

async function testIssues() {
  console.log('=== 测试用户反馈的问题 ===\n');
  
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  
  page.on('console', msg => {
    if (msg.type() === 'error') {
      console.log(`[控制台错误] ${msg.text()}`);
    }
  });

  try {
    // 进入目标管理页面
    console.log('测试问题 1: 目标管理编辑模式自动弹出');
    await page.goto(BASE_URL, { waitUntil: 'networkidle', timeout: 15000 });
    await page.click('.tab-button:has-text("目标管理")');
    await page.waitForTimeout(1000);
    
    // 检查初始状态 - 应该不是编辑模式
    let isEditing = await page.isVisible('.goal-title-input');
    console.log(`初始状态 - 编辑模式: ${isEditing ? '是' : '否'}`);
    
    if (isEditing) {
      console.log('❌ 问题复现: 进入页面时自动处于编辑模式');
    } else {
      console.log('✅ 初始状态正常');
    }
    
    // 等待 6 秒，看是否会自动进入编辑模式
    console.log('等待 6 秒...');
    await page.waitForTimeout(6000);
    
    isEditing = await page.isVisible('.goal-title-input');
    console.log(`6秒后 - 编辑模式: ${isEditing ? '是' : '否'}`);
    
    if (isEditing) {
      console.log('❌ 问题复现: 等待后自动进入编辑模式');
    } else {
      console.log('✅ 等待后状态正常');
    }
    
    // 测试问题 2: Codex 无法开启
    console.log('\n测试问题 2: Codex 启用/禁用');
    await page.click('.tab-button:has-text("Agent 配置")');
    await page.waitForTimeout(800);
    
    // 找到 Codex agent
    const codexCard = await page.locator('.agent-card:has-text("Codex")').first();
    if (await codexCard.isVisible()) {
      // 获取当前状态
      const toggle = codexCard.locator('.toggle input');
      const initialChecked = await toggle.isChecked();
      console.log(`Codex 初始状态: ${initialChecked ? '已启用' : '已禁用'}`);
      
      // 点击 toggle
      await codexCard.locator('.toggle').click();
      await page.waitForTimeout(1000);
      
      // 刷新数据
      await page.click('button:has-text("测试接口")');
      await page.waitForTimeout(2000);
      
      // 重新获取状态
      const newChecked = await page.locator('.agent-card:has-text("Codex") .toggle input').isChecked();
      console.log(`Codex 点击后状态: ${newChecked ? '已启用' : '已禁用'}`);
      
      if (initialChecked === newChecked) {
        console.log('❌ 问题复现: 点击 toggle 后状态未改变');
      } else {
        console.log('✅ Toggle 功能正常');
      }
    } else {
      console.log('❌ 未找到 Codex Agent');
    }
    
  } catch (err) {
    console.error(`\n❌ 测试失败: ${err.message}`);
    await page.screenshot({ path: 'test-issues.png', fullPage: true });
  } finally {
    await browser.close();
  }
}

testIssues();
