#![cfg(target_arch = "wasm32")]
use super::*;
use futures::executor::LocalPool;

struct Engine {
    client: Client,
    pool: LocalPool,
    bytes: Vec<u8>,
}
thread_local! {
    static ENGINE:RefCell<Engine>= {
        let pool=LocalPool::new();
        RefCell::new(Engine{client:Client::new(pool.spawner()),pool,bytes:Vec::new()})
    };
}

// 缓冲区由 Rust 持有，宿主在下一次调用前复制结果，不保留跨调用指针。
#[no_mangle]
pub extern "C" fn reserve_input(length: usize) -> *mut u8 {
    ENGINE.with_borrow_mut(|e| {
        e.bytes.resize(length, 0);
        e.bytes.as_mut_ptr()
    })
}
#[no_mangle]
pub extern "C" fn dispatch() -> *const u8 {
    ENGINE.with_borrow_mut(|e| {
        let input = serde_json::from_slice(&e.bytes).expect("Host JSON");
        e.client.accept(input);
        e.pool.run_until_stalled();
        let out = e.client.output.take();
        e.bytes.clear();
        serde_json::to_writer(&mut e.bytes, &out).expect("Core JSON");
        e.bytes.as_ptr()
    })
}
#[no_mangle]
pub extern "C" fn output_len() -> usize {
    ENGINE.with_borrow(|e| e.bytes.len())
}
