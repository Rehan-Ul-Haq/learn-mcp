-- Migration number: 0005 	 2026-12-03
--
-- A person is in a company once, with one role. Without this, a second row
-- could keep someone in after an admin removed the first.
CREATE UNIQUE INDEX member_company_user_uidx ON member (organizationId, userId);
