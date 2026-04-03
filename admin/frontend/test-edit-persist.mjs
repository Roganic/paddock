import { chromium } from 'playwright';

const BASE_URL = 'http://127.0.0.1:4174';

async function testEditPersist() {
  console.log('=== 测试编辑状态持久性 ===\n');
  
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();

  try {
    // 进入目标管理页面
    console.log('1. 进入目标管理页面');
    await page.goto(BASE_URL, { waitUntil: 'networkidle', timeout: 15000 });
    await page.click('.tab-button:has-text("目标管理")');
    await page.waitForTimeout(1000);
    
    // 点击编辑按钮
    console.log('2. 点击编辑按钮');
    await page.click('button:has-text("编辑")');
    await page.waitForTimeout(500);
    
    // 验证进入编辑模式
    const isEditingBefore = await page.isVisible('.goal-title-input');
    console.log(`   编辑模式: ${isEditingBefore ? '是' : '否'}`);
    
    if (!isEditingBefore) {
      console.log('❌ 未能进入编辑模式');
      await browser.close();
      return;
    }
    
    // 等待 7 秒（超过轮询周期 5 秒）
    console.log('3. 等待 7 秒（超过轮询周期）...');
    await page.waitForTimeout(7000);
    
    // 检查是否仍处于编辑模式
    const isEditingAfter = await page.isVisible('.goal-title-input');
    console.log(`   编辑模式: ${isEditingAfter ? '是' : '否'}`);
    
    if (isEditingAfter) {
      console.log('✅ 编辑状态保持正常（未自动退出）');
    } else {
      console.log('❌ 编辑状态丢失（自动弹回只读模式）');
      await page.screenshot({ path: 'test-edit-fail.png', fullPage: true });
    }
    
    // 测试点击里程碑弹窗
    console.log('\n4. 测试里程碑弹窗持久性');
    await page.click('button:has-text("取消")');
    await page.waitForTimeout(300);
    
    // 点击里程碑卡片打开弹窗
    await page.click('.milestone-card:first-child');
    await page.waitForTimeout(500);
    
    const isModalOpen = await page.isVisible('.modal');
    console.log(`   弹窗状态: ${isModalOpen ? '打开' : '关闭'}`);
    
    if (!isModalOpen) {
      console.log('❌ 弹窗未打开');
      await browser.close();
      return;
    }
    
    // 等待 7 秒
    console.log('5. 等待 7 秒（超过轮询周期）...');
    await page.waitForTimeout(7000);
    
    const isModalStillOpen = await page.isVisible('.modal');
    console.log(`   弹窗状态: ${isModalStillOpen ? '打开' : '关闭'}`);
    
    if (isModalStillOpen) {
      console.log('✅ 弹窗保持正常（未自动关闭）');
    } else {
      console.log('❌ 弹窗自动关闭');
    }
    
    console.log('\n=== 测试完成 ===');
    
  } catch (err) {
    console.error(`\n❌ 测试失败: ${err.message}`);
    await page.screenshot({ path: 'test-error.png', fullPage: true });
  } finally {
    await browser.close();
  }
}

testEditPersist();
