-- Migration number: 0003 	 2026-12-27
--
-- A person is in a company once, with one role. Without this, a second row
-- could keep someone in after a manager removed the first.
CREATE UNIQUE INDEX member_company_user_uidx ON member (organizationId, userId);
