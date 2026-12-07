//! ULID：48 位毫秒时间戳 + 80 位随机数，Crockford Base32 编码，共 26 个字符。
//! 同一毫秒内多次生成时随机部分单调递增，保证字典序与生成顺序一致（与 Node 版相同的算法）。

use std::sync::Mutex;

const ENCODING: &[u8; 32] = b"0123456789ABCDEFGHJKMNPQRSTVWXYZ";

struct State {
    last_time: i64,
    last_random: [u8; 16],
}

static STATE: Mutex<State> = Mutex::new(State {
    last_time: -1,
    last_random: [0; 16],
});

fn fresh_random() -> [u8; 16] {
    let mut bytes = [0u8; 16];
    getrandom::fill(&mut bytes).expect("系统随机数不可用");
    for b in &mut bytes {
        *b &= 31;
    }
    bytes
}

fn increment(digits: &[u8; 16]) -> [u8; 16] {
    let mut next = *digits;
    for i in (0..16).rev() {
        if next[i] < 31 {
            next[i] += 1;
            return next;
        }
        next[i] = 0;
    }
    // 极端情况下随机部分溢出，重新取随机数
    fresh_random()
}

pub fn ulid_at(now: i64) -> String {
    let mut st = STATE.lock().unwrap_or_else(|e| e.into_inner());
    let mut time = now;
    if time <= st.last_time {
        st.last_random = increment(&st.last_random);
        time = st.last_time;
    } else {
        st.last_time = time;
        st.last_random = fresh_random();
    }
    let mut out = [0u8; 26];
    let mut t = time.max(0) as u64;
    for i in (0..10).rev() {
        out[i] = ENCODING[(t % 32) as usize];
        t /= 32;
    }
    for (i, d) in st.last_random.iter().enumerate() {
        out[10 + i] = ENCODING[*d as usize];
    }
    String::from_utf8(out.to_vec()).expect("ULID 只含 ASCII")
}

pub fn ulid() -> String {
    ulid_at(crate::jsutil::now_ms())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn format_and_monotonic() {
        let a = ulid_at(1_000);
        let b = ulid_at(1_000);
        let c = ulid_at(999);
        assert_eq!(a.len(), 26);
        assert!(a < b && b < c, "{a} {b} {c}");
        let re = regex::Regex::new("^[0-9A-HJKMNP-TV-Z]{26}$").unwrap();
        assert!(re.is_match(&ulid()));
    }
}
