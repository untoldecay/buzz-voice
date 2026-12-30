# Derived toolchain image: official pinned rust image + the wasm32-unknown-unknown std from static.rust-lang.org.
FROM rust:1.100.0-slim-bookworm@sha256:bb875b0f8ce726053e259034848c471840e96bfe591fd52556178ae9a05e6126
RUN rustup target add wasm32-unknown-unknown && rustup target list --installed && rustc --version
