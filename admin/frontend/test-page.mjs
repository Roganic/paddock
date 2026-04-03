import { chromium } from 'playwright';

const BASE_URL = 'http://127.0.0.1:4174';

async function testPage() {
  console.log('=== 测试页面加载 ===\n');
  
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  
  page.on('console', msg => {
    console.log(`[控制台 ${msg.type()}] ${msg.text()}`);
  });
  
  page.on('pageerror', err => {
    console.log(`[页面错误] ${err.message}`);
  });

  try {
    console.log('1. 访问页面...');
    const response = await page.goto(BASE_URL, { 
      waitUntil: 'networkidle', 
      timeout: 15000 
    });
    
    console.log(`   状态码: ${response.status()}`);
    
    // 等待页面渲染
    await page.waitForTimeout(2000);
    
    // 检查关键元素
    const hero = await page.isVisible('.hero');
    const tabs = await page.isVisible('.tab-nav');
    const content = await page.isVisible('.metrics-grid, .goal-v2-panel, .kanban');
    
    console.log(`   Hero 可见: ${hero}`);
    console.log(`   标签页可见: ${tabs}`);
    console.log(`   内容可见: ${content}`);
    
    // 截图
    await page.screenshot({ path: 'test-page.png', fullPage: true });
    console.log('\n   截图已保存: test-page.png');
    
    if (hero && tabs) {
      console.log('\n✅ 页面加载成功');
    } else {
      console.log('\n❌ 页面加载异常');
    }
    
  } catch (err) {
    console.error(`\n❌ 测试失败: ${err.message}`);
    await page.screenshot({ path: 'test-error.png', fullPage: true });
  } finally {
    await browser.close();
  }
}

testPage();
