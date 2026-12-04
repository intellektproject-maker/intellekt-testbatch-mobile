class AppRoutes {
  AppRoutes._();

  // ==============================
  // AUTHENTICATION
  // ==============================
  static const splash = '/';
  static const welcome = '/welcome';
  static const login = '/login';
  static const changePassword = '/change-password';

  // ==============================
  // STUDENT
  // ==============================
  static const studentDashboard = '/student/dashboard';
  static const testBatchDashboard = '/test-batch/dashboard';
  static const testBatchRegistration = '/test-batch/registration';
  static const testBatchAcademicOverview = '/test-batch/academic-overview';
  static const testBatchMarks = '/test-batch/marks';
  static const testBatchAttendance = '/test-batch/attendance';
  static const studentAttendance = '/student/attendance';
  static const studentMarks = '/student/marks';
  static const studentTestSchedule = '/student/test-schedule';
  static const studentFee = '/student/fee';
  static const studentUsefulLinks = '/student/useful-links';
  static const studentRequestPdf = '/student/request-pdf';

  // ==============================
  // FACULTY / ADMIN
  // ==============================
  static const facultyProfile = '/faculty/profile';
  static const facultyNotifications = '/faculty/notifications';
  static const facultyTasks = '/faculty/tasks';
  static const testBatchAdminTests = '/faculty/test-batch/tests';
  static const testBatchStudentStatus = '/faculty/test-batch/student-status';
  static const testBatchAdminActions = '/faculty/test-batch/admin-actions';
  static const testBatchEditRequests = '/faculty/test-batch/edit-requests';
  static const testBatchEnterMarks = '/faculty/test-batch/enter-marks';
  static const testBatchEnterAttendance = '/faculty/test-batch/attendance';
  static const facultyRegisteredStudents = '/faculty/registered-students';
  static const facultyPostTest = '/faculty/post-test';
  static const facultyEnterMarks = '/faculty/enter-marks';
  static const facultyEnterAttendance = '/faculty/enter-attendance';
  static const facultyEnquiriesRequests = '/faculty/enquiries-requests';
  static const facultyStudentRecords = '/faculty/student-records';
  static const manageStudents = '/faculty/manage-students';
  static const manageFaculty = '/faculty/manage-faculty';
}
