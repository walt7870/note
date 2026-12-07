//! note-server：笔记服务端（Rust 版），接口与行为对齐早期 Node 版（已删除），v3 起支持多用户。

pub mod account;
pub mod admin;
pub mod app;
pub mod attachments;
pub mod auth;
pub mod classifier;
pub mod collection;
pub mod config;
pub mod db;
pub mod downloads;
pub mod enrich;
pub mod errors;
pub mod import_xhs;
pub mod jsutil;
pub mod mail;
pub mod netguard;
pub mod server;
pub mod share;
pub mod static_files;
pub mod store;
pub mod text;
pub mod theme;
pub mod tokenize;
pub mod types;
pub mod ulid;
pub mod users;
