//! Application WASM carrier: no database, network or credentials.
const CORE: &[u8] = include_bytes!("../../dist/integrations.wasm");
mod ffi;
use serde_json::{json, Value};
use std::time::{SystemTime, UNIX_EPOCH};
use wasmi::{Engine, Linker, Memory, Module, Store, TypedFunc};
type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;
struct Machine {
    store: Store<()>,
    memory: Memory,
    reserve: TypedFunc<i32, i32>,
    dispatch: TypedFunc<(), i32>,
    length: TypedFunc<(), i32>,
}
impl Machine {
    fn open(_scope: &str) -> Result<Self> {
        let engine = Engine::default();
        let module = Module::new(&engine, CORE)?;
        let mut store = Store::new(&engine, ());
        let instance = Linker::new(&engine)
            .instantiate(&mut store, &module)?
            .start(&mut store)?;
        Ok(Self {
            memory: instance.get_memory(&store, "memory").ok_or("memory")?,
            reserve: instance.get_typed_func(&store, "reserve_input")?,
            dispatch: instance.get_typed_func(&store, "dispatch")?,
            length: instance.get_typed_func(&store, "output_len")?,
            store,
        })
    }
    fn step(&mut self, mut packet: Value) -> Result<Vec<Value>> {
        if !packet.is_object() {
            return Err("invalid_frame".into());
        }
        packet["now"] = json!(SystemTime::now().duration_since(UNIX_EPOCH)?.as_millis() as u64);
        let raw = serde_json::to_vec(&packet)?;
        let base = self.reserve.call(&mut self.store, raw.len().try_into()?)?;
        self.memory.write(&mut self.store, base as usize, &raw)?;
        let offset = self.dispatch.call(&mut self.store, ())? as usize;
        let length = self.length.call(&mut self.store, ())? as usize;
        Ok(serde_json::from_slice(
            self.memory
                .data(&self.store)
                .get(offset..offset.checked_add(length).ok_or("size")?)
                .ok_or("bounds")?,
        )?)
    }
    fn pump(&mut self, frame: Value) -> Result<Vec<Value>> {
        self.step(frame)
    }
}
