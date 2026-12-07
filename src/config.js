/**
 * WhatsToot Bot - Application Configuration
 * 
 * يقرأ الإعدادات من ملف .env ويوفر ثوابت وقيم افتراضية
 * بديل لـ config/app.php
 */

const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });

const env = (key, defaultValue = '') => process.env[key] || defaultValue;
const envInt = (key, defaultValue = 0) => parseInt(process.env[key], 10) || defaultValue;
const envBool = (key, defaultValue = false) => {
    const val = process.env[key];
    if (val === undefined || val === '') return defaultValue;
    return val === 'true' || val === '1';
};

// =============================================
// Paths
// =============================================
const BASE_PATH = path.join(__dirname, '..');
const STORAGE_PATH = path.join(BASE_PATH, 'storage');
const TEMP_PATH = path.join(STORAGE_PATH, 'temp');
const LOGS_PATH = path.join(STORAGE_PATH, 'logs');
const DB_PATH = path.join(BASE_PATH, 'database', 'bot.sqlite');
const CREDENTIALS_PATH = path.join(BASE_PATH, 'credentials');

// =============================================
// Storage Engine (synology or gdrive)
// =============================================
const STORAGE_ENGINE = env('STORAGE_ENGINE', 'synology');

// Synology NAS Settings
const SYNOLOGY_URL = env('SYNOLOGY_URL');
// عنوان احتياطي (مثلاً QuickConnect) يُستخدم تلقائياً إذا تعذر الاتصال بالعنوان المباشر
const SYNOLOGY_FALLBACK_URL = env('SYNOLOGY_FALLBACK_URL', '');
const SYNOLOGY_USER = env('SYNOLOGY_USER');
const SYNOLOGY_PASS = env('SYNOLOGY_PASS');
const SYNOLOGY_BASE_PATH = env('SYNOLOGY_BASE_PATH', '/photo/work_orders');

// Google Drive Settings
const GDRIVE_CREDENTIALS_PATH = env('GDRIVE_CREDENTIALS_PATH', 'credentials/google-service-account.json');
const GDRIVE_ROOT_FOLDER_ID = env('GDRIVE_ROOT_FOLDER_ID', '');

// =============================================
// Work Order Settings
// =============================================
const WORK_ORDER_DIGITS = envInt('WORK_ORDER_DIGITS', 9);
// تعبير نمطي يدعم أوامر العمل العادية (9 أرقام) وأوامر عمل الطوارئ (10 أرقام تبدأ بالرقم 4)
const EMERGENCY_WO_REGEX = /(?<!\d)(4\d{9})(?!\d)/;
const WORK_ORDER_REGEX = new RegExp(`(?<!\\d)(?:(4\\d{9})|(\\d{${WORK_ORDER_DIGITS}}))(?!\\d)`);

function isEmergencyWorkOrder(wo) {
    return /^4\d{9}$/.test(String(wo || '').trim());
}

// =============================================
// Timing Settings
// =============================================
const AWAIT_TIMEOUT_SECONDS = envInt('AWAIT_TIMEOUT_SECONDS', 90);

// =============================================
// App Settings
// =============================================
const APP_ENV = env('APP_ENV', 'production');
const APP_URL = env('APP_URL', 'http://localhost');
const APP_DEBUG = envBool('APP_DEBUG', false);
const APP_TIMEZONE = env('APP_TIMEZONE', 'Asia/Riyadh');
const AUTO_REPLY_ENABLED = envBool('AUTO_REPLY_ENABLED', true);

// =============================================
// Server Settings
// =============================================
const PORT = envInt('PORT', 3000);
// 0.0.0.0 = متاح من الخارج مباشرة. ضع 127.0.0.1 إذا كانت اللوحة خلف nginx فقط
const HOST = env('HOST', '0.0.0.0');
const API_KEY = env('API_KEY', 'whatstoot_bot_2026_secure_key');

// =============================================
// Monitored Groups
// =============================================
const MONITORED_GROUPS_RAW = env('MONITORED_GROUPS', 'all');
const MONITORED_GROUPS = MONITORED_GROUPS_RAW === 'all' 
    ? 'all' 
    : MONITORED_GROUPS_RAW.split(',').map(g => g.trim());

// =============================================
// Email Reader Settings
// =============================================
const EMAIL_IMAP_HOST = env('EMAIL_IMAP_HOST', 'mail.toot-t.com');
const EMAIL_IMAP_PORT = envInt('EMAIL_IMAP_PORT', 993);
const EMAIL_USER = env('EMAIL_USER', '');
const EMAIL_PASS = env('EMAIL_PASS', '');
const EMAIL_CHECK_INTERVAL = envInt('EMAIL_CHECK_INTERVAL', 60);
const EMAIL_WHATSAPP_NUMBER = env('EMAIL_WHATSAPP_NUMBER', '0537266407');
const EMAIL_ENABLED = envBool('EMAIL_ENABLED', false);

// =============================================
// Admin Email Alert Settings
// =============================================
const ALERT_SMTP_HOST = env('ALERT_SMTP_HOST', 'smtp.gmail.com');
const ALERT_SMTP_PORT = envInt('ALERT_SMTP_PORT', 465);
const ALERT_SMTP_USER = env('ALERT_SMTP_USER', 'asd86064@gmail.com');
const ALERT_SMTP_PASS = env('ALERT_SMTP_PASS', 'tqxrbosjrlabhcbt');
const ALERT_EMAIL_TO = env('ALERT_EMAIL_TO', 'musta.ishag@gmail.com');
const ALERT_ENABLED = envBool('ALERT_ENABLED', true);

module.exports = {
    // Paths
    BASE_PATH, STORAGE_PATH, TEMP_PATH, LOGS_PATH, DB_PATH, CREDENTIALS_PATH,
    // Storage
    STORAGE_ENGINE, 
    SYNOLOGY_URL, SYNOLOGY_FALLBACK_URL, SYNOLOGY_USER, SYNOLOGY_PASS, SYNOLOGY_BASE_PATH,
    GDRIVE_CREDENTIALS_PATH, GDRIVE_ROOT_FOLDER_ID,
    // Work Order
    WORK_ORDER_DIGITS, WORK_ORDER_REGEX, EMERGENCY_WO_REGEX, isEmergencyWorkOrder, AWAIT_TIMEOUT_SECONDS,
    // App
    APP_ENV, APP_URL, APP_DEBUG, APP_TIMEZONE, AUTO_REPLY_ENABLED,
    // Server
    PORT, HOST, API_KEY,
    // Groups
    MONITORED_GROUPS,
    // Email
    EMAIL_IMAP_HOST, EMAIL_IMAP_PORT, EMAIL_USER, EMAIL_PASS,
    EMAIL_CHECK_INTERVAL, EMAIL_WHATSAPP_NUMBER, EMAIL_ENABLED,
    // Alerts
    ALERT_SMTP_HOST, ALERT_SMTP_PORT, ALERT_SMTP_USER, ALERT_SMTP_PASS,
    ALERT_EMAIL_TO, ALERT_ENABLED,
};

