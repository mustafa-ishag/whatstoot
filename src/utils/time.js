/**
 * توقيت التطبيق (افتراضياً الرياض).
 * قاعدة البيانات تخزن الأوقات بتوقيت UTC بصيغة "YYYY-MM-DD HH:mm:ss"؛
 * هذه الدوال تحوّل إلى توقيت الرياض للعرض وأسماء الملفات وحساب "اليوم".
 */
const TIMEZONE = process.env.APP_TIMEZONE || 'Asia/Riyadh';

const partsFmt = new Intl.DateTimeFormat('en-CA', {
    timeZone: TIMEZONE,
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
    hourCycle: 'h23',
});

function localParts(date = new Date()) {
    const p = {};
    for (const { type, value } of partsFmt.formatToParts(date)) p[type] = value;
    return p;
}

/** "YYYY-MM-DD" بتوقيت الرياض */
function localDate(date = new Date()) {
    const p = localParts(date);
    return `${p.year}-${p.month}-${p.day}`;
}

/** "YYYY-MM-DD HH:mm:ss" بتوقيت الرياض */
function localDateTime(date = new Date()) {
    const p = localParts(date);
    return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}:${p.second}`;
}

/** "YYYYMMDD_HHmmss" بتوقيت الرياض لأسماء الملفات */
function fileStamp(date = new Date()) {
    const p = localParts(date);
    return `${p.year}${p.month}${p.day}_${p.hour}${p.minute}${p.second}`;
}

/** فرق توقيت المنطقة عن UTC بالدقائق في لحظة معينة */
function offsetMinutes(date = new Date()) {
    const p = localParts(date);
    const asUtc = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second);
    return Math.round((asUtc - Math.floor(date.getTime() / 1000) * 1000) / 60000);
}

/**
 * بداية يوم محلي (YYYY-MM-DD بتوقيت الرياض) معبراً عنها بصيغة UTC المخزنة في قاعدة البيانات
 * مثال: "2026-12-05" => "2026-12-04 21:00:00"
 */
function localDayStartUtc(localDay) {
    const [y, m, d] = localDay.split('-').map(Number);
    const guess = new Date(Date.UTC(y, m - 1, d));
    const utc = new Date(guess.getTime() - offsetMinutes(guess) * 60000);
    return utc.toISOString().replace('T', ' ').substring(0, 19);
}

/** تنسيق عربي ميلادي للرسائل والتنبيهات */
function formatArabic(date = new Date()) {
    return date.toLocaleString('ar-SA-u-ca-gregory', { timeZone: TIMEZONE });
}

module.exports = { TIMEZONE, localDate, localDateTime, fileStamp, offsetMinutes, localDayStartUtc, formatArabic };
