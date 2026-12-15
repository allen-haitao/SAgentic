import {defineConfig} from '@playwright/test'
export default defineConfig({testDir:'tests',testMatch:'**/*.spec.ts',workers:1,use:{baseURL:'http://127.0.0.1:4345'},webServer:{command:'npm start',url:'http://127.0.0.1:4345/api/session',env:{PORT:'4345',PUBLIC_ORIGIN:'http://127.0.0.1:4345',GUARD_TEST_MEMORY:'1'}}})

