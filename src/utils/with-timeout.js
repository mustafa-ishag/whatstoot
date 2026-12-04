/**
 * withTimeout - يضمن ألا ينتظر أي وعد (Promise) إلى الأبد.
 * أي عملية تتعلق بالمتصفح أو الشبكة يجب أن تمر من هنا حتى لا يتجمد البوت.
 */

class TimeoutError extends Error {
    constructor(label, ms) {
        super(`${label} timed out after ${ms}ms`);
        this.name = 'TimeoutError';
        this.isTimeout = true;
    }
}

function withTimeout(promise, ms, label = 'operation') {
    let timer;
    const timeout = new Promise((_, reject) => {
        timer = setTimeout(() => reject(new TimeoutError(label, ms)), ms);
        if (timer.unref) timer.unref();
    });
    return Promise.race([Promise.resolve(promise), timeout]).finally(() => clearTimeout(timer));
}

module.exports = { withTimeout, TimeoutError };
