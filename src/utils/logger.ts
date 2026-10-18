import { createLogger, format, transports } from 'winston';
import { formatLogLine, logDetails } from './logDetails';

const sink = createLogger({
  level: 'info',
  format: format.combine(
    format.timestamp(),
    format.printf(({ level, message, timestamp, details }) =>
      formatLogLine(timestamp, level, message, details),
    ),
  ),
  transports: [
    new transports.Console({ format: format.colorize({ all: true }) }),
    new transports.File({
      filename: 'logs/error.log',
      level: 'error',
      maxsize: 5 * 1024 * 1024,
      maxFiles: 5,
      tailable: true,
    }),
    new transports.File({
      filename: 'logs/combined.log',
      maxsize: 5 * 1024 * 1024,
      maxFiles: 5,
      tailable: true,
    }),
  ],
});

// Callers supply English operation messages, never user input or raw exception text.
export const logger = {
  info: (message: string, ...details: unknown[]) =>
    sink.info(message, { details: logDetails(details) }),
  warn: (message: string, ...details: unknown[]) =>
    sink.warn(message, { details: logDetails(details) }),
  error: (message: string, ...details: unknown[]) =>
    sink.error(message, { details: logDetails(details) }),
  debug: (message: string, ...details: unknown[]) =>
    sink.debug(message, { details: logDetails(details) }),
};
