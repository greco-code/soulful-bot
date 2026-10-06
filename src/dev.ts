// Development launchers must enforce safety checks even if NODE_ENV was inherited.
process.env.NODE_ENV = 'development';
require('./index');

export {};
