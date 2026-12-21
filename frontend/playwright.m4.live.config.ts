import { defineConfig, devices } from '@playwright/test'
import path from 'node:path'
if (process.env.UNG_M4_LIVE_MODE !== '1') throw new Error('STOP: use only the guarded live-stack runner')
if (process.env.UNG_M4_LIVE_BASE !== 'http://127.0.0.1:13124') throw new Error('STOP: incorrect M4 frontend origin')
if (!process.env.UNG_M4_LIVE_FIXTURE || !path.isAbsolute(process.env.UNG_M4_LIVE_FIXTURE)) throw new Error('STOP: absolute fixture required')
const reports=process.env.UNG_M4_LIVE_REPORTS
if (!reports || !path.isAbsolute(reports)) throw new Error('STOP: isolated reports directory missing')
export default defineConfig({
  testDir: path.resolve(__dirname),testMatch: process.env.UNG_RDP_PROGRAMME_IMPORT_MODE === '1'
    ? ['m4-live-learning.spec.ts', 'programme-import-live.spec.ts'] : 'm4-live-learning.spec.ts',
  workers:1,retries:0,fullyParallel:false,forbidOnly:true,
  timeout:180000,expect:{timeout:25000},
  reporter:[['list'],['html',{outputFolder:path.join(reports,'html'),open:'never'}]],
  outputDir:path.join(reports,'traces'),
  use:{...devices['Desktop Chrome'],browserName:'chromium',channel:process.env.UNG_M4_BROWSER_CHANNEL,headless:true,baseURL:process.env.UNG_M4_LIVE_BASE,trace:'retain-on-failure',screenshot:'only-on-failure',video:'off'},
})
