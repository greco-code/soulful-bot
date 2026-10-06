import { AdminService } from '../src/services/adminService';
import { database } from './setup';

// Attendance service cases now run against real PostgreSQL in integration/attendance.test.ts.
const { query, release } = database;

beforeEach(() => query.mockReset());

it('protects the last admin', async () => {
  query
    .mockResolvedValueOnce({ rows: [{ user_id: 123 }] })
    .mockResolvedValueOnce({ rows: [{ count: '1' }] });
  expect(await AdminService.removeAdmin(123)).toBe(false);
  expect(query).toHaveBeenCalledTimes(2);
});

it('removes an admin when another admin remains', async () => {
  query
    .mockResolvedValueOnce({ rows: [{ user_id: 123 }] })
    .mockResolvedValueOnce({ rows: [{ count: '2' }] })
    .mockResolvedValueOnce({ rowCount: 1 });
  expect(await AdminService.removeAdmin(123)).toBe(true);
  expect(query).toHaveBeenLastCalledWith(expect.stringContaining('DELETE FROM admins'), [123]);
});

it('denies admin status on a failed database lookup', async () => {
  query.mockRejectedValueOnce(new Error('Database unavailable'));
  expect(await AdminService.checkAdminStatus(123)).toBe(false);
  expect(release).toHaveBeenCalledTimes(1);
});
