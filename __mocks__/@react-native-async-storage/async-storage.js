// Manual mock for the native key/value store, picked up AUTOMATICALLY by Jest for every
// suite (a `__mocks__` folder beside `node_modules` needs no `jest.mock()` call). The real
// module needs a native binding that doesn't exist under Jest, so any suite rendering a
// screen that remembers device-local state — the Circles pager's last-viewed ring, via
// `@/lib/active-circle-memory` — would otherwise fail to import.
//
// The package's own mock is a working IN-MEMORY store, not a set of inert stubs, so tests
// can round-trip a write and read it back. Reset between tests with `AsyncStorage.clear()`.
module.exports = require('@react-native-async-storage/async-storage/jest/async-storage-mock');
