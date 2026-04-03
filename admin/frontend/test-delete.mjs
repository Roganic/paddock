import { chromium } from 'playwright';

const BASE_URL = 'http://127.0.0.1:4174';

async function testDelete() {
  console.log('=== 测试删除功能 ===\n');
  
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();

  try {
    // 进入目标管理页面
    console.log('1. 进入目标管理页面');
    await page.goto(BASE_URL, { waitUntil: 'networkidle', timeout: 15000 });
    await page.click('.tab-button:has-text("目标管理")');
    await page.waitForTimeout(1000);
    
    // 进入编辑模式
    console.log('2. 进入编辑模式');
    await page.click('button:has-text("编辑")');
    await page.waitForTimeout(500);
    
    // 获取当前目标数量
    const initialGoalCount = await page.locator('.goal-section').count();
    console.log(`   当前目标数量: ${initialGoalCount}`);
    
    // 检查是否有删除按钮
    const goalDeleteBtn = await page.isVisible('.goal-title-row .btn-danger');
    console.log(`   目标删除按钮可见: ${goalDeleteBtn ? '是' : '否'}`);
    
    // 检查里程碑删除按钮
    const milestoneDeleteBtn = await page.isVisible('.milestone-actions .btn-danger');
    console.log(`   里程碑删除按钮可见: ${milestoneDeleteBtn ? '是' : '否'}`);
    
    // 检查动作删除按钮
    const actionDeleteBtn = await page.isVisible('.action-item .btn-xs');
    console.log(`   动作删除按钮可见: ${actionDeleteBtn ? '是' : '否'}`);
    
    // 测试里程碑删除（不实际删除，只检查对话框）
    console.log('\n3. 测试删除确认对话框');
    
    // 设置对话框处理程序
    page.on('dialog', async dialog => {
      console.log(`   对话框: ${dialog.message()}`);
      await dialog.dismiss();
    });
    
    // 点击里程碑删除按钮
    await page.click('.milestone-actions .btn-danger');
    await page.waitForTimeout(500);
    
    console.log('\n✅ 删除功能测试通过');
    
  } catch (err) {
    console.error(`\n❌ 测试失败: ${err.message}`);
    await page.screenshot({ path: 'test-delete-error.png', fullPage: true });
  } finally {
    await browser.close();
  }
}

testDelete();
