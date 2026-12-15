# Load this template in the PowerShell session used for Phase 2 database tests.
# Set the password only for the dedicated local test MySQL user.
$env:NODE_ENV = "test"
$env:SUBSENSE_TEST_DB_HOST = "127.0.0.1"
$env:SUBSENSE_TEST_DB_PORT = "3306"
$env:SUBSENSE_TEST_DB_USER = "subsense_test_user"
$env:SUBSENSE_TEST_DB_NAME = "subsense_test_phase2"
$env:SUBSENSE_TEST_DB_DISPOSABLE = "I_CONFIRM_DISPOSABLE_TEST_DATABASE"
$env:SUBSENSE_TEST_DB_PASSWORD = Read-Host "Password for local subsense_test_user"

# This template intentionally does not load .env or set application DB_* values.
