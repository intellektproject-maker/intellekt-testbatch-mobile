import 'dart:convert';

import 'package:dio/dio.dart';
import 'package:flutter/foundation.dart';
import 'package:firebase_messaging/firebase_messaging.dart';
import 'package:flutter_local_notifications/flutter_local_notifications.dart';
import 'package:go_router/go_router.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../core/api/api_client.dart';
import '../core/api/api_routes.dart';
import '../models/fee.dart';
import '../providers/auth_provider.dart';
import '../routes/app_routes.dart';
import '../services/student/fee_service.dart';

class PushNotificationService {
  PushNotificationService._();

  static final PushNotificationService instance = PushNotificationService._();

  final FirebaseMessaging _messaging = FirebaseMessaging.instance;
  final FlutterLocalNotificationsPlugin _localNotifications =
      FlutterLocalNotificationsPlugin();
  final Dio _dio = ApiClient().dio;
  String? _rollNo;
  String? _facultyId;
  GoRouter? _router;
  AuthProvider? _authProvider;
  Map<String, dynamic>? _pendingNotificationData;

  // Remains true for this app launch even after the payload is consumed.
  // Splash must not overwrite notification navigation with the role landing page.
  bool _notificationLaunchReceived = false;

  bool get hasNotificationLaunch => _notificationLaunchReceived;

  static const AndroidNotificationChannel _androidChannel =
      AndroidNotificationChannel(
        'intellekt_high_importance',
        'Intellekt notifications',
        description: 'Test, attendance, marks and student updates',
        importance: Importance.max,
      );

  static const String _lastFeeReminderPrefix = 'last_fee_reminder_';
  static const String _inAppNotificationsPrefix = 'in_app_notifications_';
  static const int _maxInAppNotifications = 30;
  static const Duration _feeReminderInterval = Duration(hours: 24);

  Future<void> initialize() async {
    debugPrint('[PushTap] initialize started');
    const initializationSettings = InitializationSettings(
      android: AndroidInitializationSettings('@mipmap/ic_launcher'),
      iOS: DarwinInitializationSettings(),
    );

    await _localNotifications.initialize(
      initializationSettings,
      onDidReceiveNotificationResponse: _handleLocalNotificationTap,
    );

    // Handle a local notification tapped while the app was terminated.
    final launchDetails =
        await _localNotifications.getNotificationAppLaunchDetails();
    final launchResponse = launchDetails?.notificationResponse;
    debugPrint('[PushTap] local launch: didLaunch=${launchDetails?.didNotificationLaunchApp}, hasResponse=${launchResponse != null}');
    if (launchDetails?.didNotificationLaunchApp == true &&
        launchResponse != null) {
      _handleLocalNotificationTap(launchResponse);
    }

    await _localNotifications
        .resolvePlatformSpecificImplementation<
          AndroidFlutterLocalNotificationsPlugin
        >()
        ?.createNotificationChannel(_androidChannel);

    final permission = await _messaging.requestPermission(
      alert: true,
      badge: true,
      sound: true,
    );

    debugPrint(
      'Notification permission: ${permission.authorizationStatus.name}',
    );

    await _messaging.setForegroundNotificationPresentationOptions(
      alert: true,
      badge: true,
      sound: true,
    );

    _messaging.onTokenRefresh.listen((token) async {
      final rollNo = _rollNo;
      if (rollNo != null) {
        await _saveStudentToken(rollNo, token);
        return;
      }

      final facultyId = _facultyId;
      if (facultyId != null) {
        await _saveFacultyToken(facultyId, token);
      }
    });

    FirebaseMessaging.onMessageOpenedApp.listen((message) {
      debugPrint('[PushTap] onMessageOpenedApp received');
      _handleNotificationTap(message);
    });
    FirebaseMessaging.onMessage.listen(_showForegroundNotification);
    final initialMessage = await _messaging.getInitialMessage();
    debugPrint('[PushTap] getInitialMessage: ${initialMessage == null ? 'null' : 'received'}');
    if (initialMessage != null) _handleNotificationTap(initialMessage);
  }

  /// Connects push-notification taps to the application's authenticated router.
  void attachNavigation({
    required GoRouter router,
    required AuthProvider authProvider,
  }) {
    _router = router;
    debugPrint('[PushTap] navigation attached; authInitialized=${authProvider.isInitialized}, loggedIn=${authProvider.isLoggedIn}');

    if (!identical(_authProvider, authProvider)) {
      _authProvider?.removeListener(_openPendingRouteIfReady);
      _authProvider = authProvider;
      authProvider.addListener(_openPendingRouteIfReady);
    }

    _openPendingRouteIfReady();
  }

  Future<void> registerForStudent(String rollNo) async {
    _rollNo = rollNo.toUpperCase().trim();
    _facultyId = null;

    try {
      final token = await _messaging.getToken();
      if (token != null && token.isNotEmpty) {
        await _saveStudentToken(_rollNo!, token);
      }
    } catch (error) {
      debugPrint('Device notification registration failed: $error');
    }

    await check24HourFeeReminder(_rollNo!);
  }

  Future<void> unregisterCurrentStudent() async {
    final rollNo = _rollNo;
    final token = await _messaging.getToken();
    if (rollNo != null && token != null) {
      await _dio.delete(
        ApiRoutes.deviceToken,
        data: {'roll_no': rollNo, 'token': token},
      );
    }
    _rollNo = null;
  }

  Future<void> registerForFaculty(String facultyId) async {
    _facultyId = facultyId.toUpperCase().trim();
    _rollNo = null;

    try {
      final token = await _messaging.getToken();
      if (token != null && token.isNotEmpty) {
        await _saveFacultyToken(_facultyId!, token);
      }
    } catch (error) {
      debugPrint('Faculty device notification registration failed: $error');
      rethrow;
    }
  }

  Future<void> unregisterCurrentFaculty() async {
    final facultyId = _facultyId;
    final token = await _messaging.getToken();

    if (facultyId != null && token != null && token.isNotEmpty) {
      await _dio.delete(
        ApiRoutes.facultyDeviceToken,
        data: {'faculty_id': facultyId, 'token': token},
      );
    }

    _facultyId = null;
  }

  Future<void> _saveStudentToken(String rollNo, String token) async {
    await _dio.post(
      ApiRoutes.deviceToken,
      data: {
        'roll_no': rollNo,
        'token': token,
        'platform': defaultTargetPlatform == TargetPlatform.android
            ? 'android'
            : defaultTargetPlatform.name,
      },
    );

    debugPrint('Notification device registered for student $rollNo');
  }

  Future<void> _saveFacultyToken(String facultyId, String token) async {
    await _dio.post(
      ApiRoutes.facultyDeviceToken,
      data: {
        'faculty_id': facultyId,
        'token': token,
        'platform': defaultTargetPlatform == TargetPlatform.android
            ? 'android'
            : defaultTargetPlatform.name,
      },
    );

    debugPrint('Notification device registered for faculty $facultyId');
  }

  Future<void> check24HourFeeReminder(String rollNo) async {
    try {
      final prefs = await SharedPreferences.getInstance();
      final key = '$_lastFeeReminderPrefix$rollNo';
      final lastShownMillis = prefs.getInt(key);
      final now = DateTime.now();

      if (lastShownMillis != null) {
        final lastShown = DateTime.fromMillisecondsSinceEpoch(lastShownMillis);
        if (now.difference(lastShown) < _feeReminderInterval) {
          debugPrint('24-hour fee reminder skipped for $rollNo');
          return;
        }
      }

      final fees = await FeeService.getFees(rollNo);
      if (fees.isEmpty) {
        debugPrint('No fee record available for $rollNo');
        return;
      }

      final reminderFee = fees.cast<Fee?>().firstWhere(
            (fee) => fee?.reminderEnabled == true,
        orElse: () => null,
      );

      if (reminderFee == null) {
        debugPrint('Fee reminder is disabled for $rollNo');
        return;
      }

      final balance = reminderFee.balance;
      final dueDate = reminderFee.nextDue;
      final body = dueDate == null
          ? 'Your fee reminder is enabled. Pending balance: ₹${balance.toStringAsFixed(2)}.'
          : 'Your fee reminder is enabled. Pending balance: ₹${balance.toStringAsFixed(2)}. Due: ${_formatDate(dueDate)}.';

      await _localNotifications.show(
        ('fee-reminder-$rollNo').hashCode,
        'Fee Reminder',
        body,
        const NotificationDetails(
          android: AndroidNotificationDetails(
            'intellekt_high_importance',
            'Intellekt notifications',
            channelDescription: 'Test, attendance, marks and student updates',
            importance: Importance.max,
            priority: Priority.high,
            icon: '@mipmap/ic_launcher',
          ),
        ),
        payload: jsonEncode({'module_name': 'fee'}),
      );

      await prefs.setInt(key, now.millisecondsSinceEpoch);
      debugPrint('24-hour fee reminder shown for $rollNo');
    } catch (error) {
      debugPrint('24-hour fee reminder check failed for $rollNo: $error');
    }
  }

  String _formatDate(DateTime date) {
    final local = date.toLocal();
    return '${local.day.toString().padLeft(2, '0')}/'
        '${local.month.toString().padLeft(2, '0')}/'
        '${local.year}';
  }

  static Future<void> storeBackgroundNotification(RemoteMessage message) async {
    final notification = message.notification;
    final title = notification?.title ?? message.data['title']?.toString() ?? 'INTELLEKT';
    final body = notification?.body ?? message.data['body']?.toString() ?? '';
    await _storeInAppNotification(
      rollNo: message.data['roll_no']?.toString(),
      title: title,
      body: body,
      data: message.data,
    );
  }

  static Future<void> _storeInAppNotification({
    String? rollNo,
    required String title,
    required String body,
    Map<String, dynamic> data = const {},
  }) async {
    if (rollNo == null || rollNo.trim().isEmpty) return;

    final prefs = await SharedPreferences.getInstance();
    final key = _inAppNotificationsPrefix + rollNo.trim().toUpperCase();
    final existing = prefs.getStringList(key) ?? <String>[];
    final item = jsonEncode({
      'title': title,
      'body': body,
      'timestamp': DateTime.now().toIso8601String(),
      'data': data.map((key, value) => MapEntry(key, value.toString())),
    });
    existing.insert(0, item);
    if (existing.length > _maxInAppNotifications) {
      existing.removeRange(_maxInAppNotifications, existing.length);
    }
    await prefs.setStringList(key, existing);
  }

  Future<List<Map<String, dynamic>>> getInAppNotifications(String rollNo) async {
    final normalizedRollNo = rollNo.trim().toUpperCase();
    final prefs = await SharedPreferences.getInstance();
    final key = _inAppNotificationsPrefix + normalizedRollNo;

    // One-time cleanup of legacy Test Batch history for this account.
    // Other notification modules are deliberately preserved.
    final cleanupKey = 'test_batch_notification_history_cleaned_$normalizedRollNo';
    if (prefs.getBool(cleanupKey) != true) {
      try {
        await _dio.delete(
          '/student-notifications/test-batch/${Uri.encodeComponent(normalizedRollNo)}',
        );
        final cached = prefs.getStringList(key) ?? <String>[];
        final preserved = <String>[];
        for (final raw in cached) {
          try {
            final decoded = jsonDecode(raw);
            final data = decoded is Map ? decoded['data'] : null;
            final module = data is Map
                ? (data['module_name'] ?? data['module'] ?? '').toString()
                : '';
            if (!module.toLowerCase().startsWith('test-batch')) {
              preserved.add(raw);
            }
          } catch (_) {
            // Discard malformed legacy cache entries during cleanup.
          }
        }
        await prefs.setStringList(key, preserved);
        await prefs.setBool(cleanupKey, true);
      } catch (error) {
        debugPrint('Legacy Test Batch notification cleanup will retry: $error');
      }
    }

    final values = prefs.getStringList(key) ?? <String>[];
    final localNotifications = <Map<String, dynamic>>[];
    for (final value in values) {
      try {
        final decoded = jsonDecode(value);
        if (decoded is Map<String, dynamic>) {
          localNotifications.add(decoded);
        }
      } catch (_) {}
    }

    // Load server-persisted notifications as well as notifications received
    // locally by FCM. This keeps the bell populated after reinstall/login and
    // when the app was offline while an event was created.
    try {
      final response = await _dio.get(
        '/student-notifications/${Uri.encodeComponent(normalizedRollNo)}',
      );
      final remoteRows = response.data is List
          ? (response.data as List)
          : const <dynamic>[];
      final remoteNotifications = remoteRows
          .whereType<Map>()
          .map((row) {
            final module = row['module_name']?.toString() ?? 'general';
            final title = switch (module.toLowerCase()) {
              'test-batch-test' => 'New Test Posted',
              'test-batch-attendance' => 'Test Attendance Updated',
              'test-batch-marks' => 'Test Marks Published',
              _ => 'INTELLEKT Notification',
            };
            return <String, dynamic>{
              'id': row['id'],
              'title': title,
              'body': row['message']?.toString() ?? '',
              'timestamp': row['created_at']?.toString() ??
                  DateTime.now().toIso8601String(),
              'data': <String, dynamic>{
                'module_name': module,
                'roll_no': normalizedRollNo,
              },
            };
          })
          .toList();

      final combined = <Map<String, dynamic>>[
        ...remoteNotifications,
        ...localNotifications,
      ];
      final seen = <String>{};
      final unique = <Map<String, dynamic>>[];
      for (final item in combined) {
        final data = item['data'] is Map
            ? Map<String, dynamic>.from(item['data'] as Map)
            : <String, dynamic>{};
        final module = (data['module_name'] ?? data['module'] ?? 'general')
            .toString()
            .trim()
            .toLowerCase();
        final testCode = (data['test_code'] ?? '').toString().trim().toUpperCase();
        // Server and FCM timestamps differ for the same event.
        final signature = [
          module,
          testCode,
          (item['title'] ?? '').toString().trim().toLowerCase(),
          (item['body'] ?? '').toString().trim().toLowerCase().replaceAll(RegExp(r'\s+'), ' '),
        ].join('|');
        if (seen.add(signature)) unique.add(item);
      }
      unique.sort((a, b) => (b['timestamp'] ?? '')
          .toString()
          .compareTo((a['timestamp'] ?? '').toString()));
      return unique.take(_maxInAppNotifications).toList();
    } catch (error) {
      debugPrint('Server notification history unavailable: $error');
      return localNotifications;
    }
  }

  Future<void> clearInAppNotifications(String rollNo) async {
    final normalizedRollNo = rollNo.trim().toUpperCase();
    final prefs = await SharedPreferences.getInstance();
    await prefs.remove(_inAppNotificationsPrefix + normalizedRollNo);
    await _dio.delete(
      '/student-notifications/test-batch/${Uri.encodeComponent(normalizedRollNo)}',
    );
    await prefs.setBool('test_batch_notification_history_cleaned_$normalizedRollNo', true);
  }

  Future<void> _showForegroundNotification(RemoteMessage message) async {
    if (defaultTargetPlatform != TargetPlatform.android) return;

    final notification = message.notification;
    if (notification == null) return;

    await _storeInAppNotification(
      rollNo: message.data['roll_no']?.toString() ?? _rollNo,
      title: notification.title ?? 'INTELLEKT',
      body: notification.body ?? '',
      data: message.data,
    );

    await _localNotifications.show(
      message.messageId?.hashCode ??
          DateTime.now().millisecondsSinceEpoch.remainder(2147483647),
      notification.title ?? 'Intellekt',
      notification.body ?? '',
      const NotificationDetails(
        android: AndroidNotificationDetails(
          'intellekt_high_importance',
          'Intellekt notifications',
          channelDescription: 'Test, attendance, marks and student updates',
          importance: Importance.max,
          priority: Priority.high,
          autoCancel: true,
          ongoing: false,
          icon: '@mipmap/ic_launcher',
        ),
      ),
      payload: jsonEncode({
        ...message.data,
        'title': notification.title ?? 'INTELLEKT',
        'body': notification.body ?? '',
      }),
    );
  }

  /// Opens a notification payload from an in-app notification list.
  /// Routing is resolved only after the authenticated role is available.
  void openNotificationData(Map<String, dynamic> data) {
    _pendingNotificationData = Map<String, dynamic>.from(data);
    _openPendingRouteIfReady();
  }

  void _handleLocalNotificationTap(NotificationResponse response) {
    // Dismiss the tray item only after the user taps it.
    final notificationId = response.id;
    if (notificationId != null) {
      _localNotifications.cancel(notificationId);
    }
    final payload = response.payload;
    _notificationLaunchReceived = true;
    if (payload == null || payload.isEmpty) return;

    try {
      final decoded = jsonDecode(payload);
      if (decoded is Map<String, dynamic>) {
        _pendingNotificationData = Map<String, dynamic>.from(decoded);
        _openPendingRouteIfReady();
      }
    } catch (error) {
      debugPrint('Could not open foreground notification: $error');
    }
  }

  void _handleNotificationTap(RemoteMessage message) {
    _notificationLaunchReceived = true;
    debugPrint('[PushTap] Firebase notification tap received; messageId=${message.messageId}, dataKeys=${message.data.keys.toList()}, title=${message.notification?.title}, body=${message.notification?.body}');
    // Preserve the payload until authentication is ready so the same
    // notification can be routed safely for the signed-in role.
    final data = Map<String, dynamic>.from(message.data);
    final notification = message.notification;
    if ((data['title'] == null || data['title'].toString().trim().isEmpty) &&
        notification?.title != null) {
      data['title'] = notification!.title;
    }
    if ((data['body'] == null || data['body'].toString().trim().isEmpty) &&
        notification?.body != null) {
      data['body'] = notification!.body;
    }
    _pendingNotificationData = data;
    debugPrint('[PushTap] pending payload saved; hasModule=${data.containsKey('module_name') || data.containsKey('module')}, hasTaskText=${('${data['title'] ?? ''} ${data['body'] ?? ''} ${data['message'] ?? ''}').toLowerCase().contains('task')}');
    _openPendingRouteIfReady();
  }

  String? _routeForPayload(Map<String, dynamic> data) {
    final auth = _authProvider;
    final user = auth?.user;
    if (auth == null || user == null) return null;

    final nested = data['data'] is Map
        ? Map<String, dynamic>.from(data['data'] as Map)
        : <String, dynamic>{};
    final module = (data['module_name'] ??
            data['module'] ??
            data['type'] ??
            nested['module_name'] ??
            nested['module'] ??
            nested['type'])
        ?.toString()
        .trim()
        .toLowerCase()
        .replaceAll('_', '-');
    final title = (data['title'] ?? nested['title'] ?? '')
        .toString()
        .trim()
        .toLowerCase();
    final reminderType = (data['reminder_type'] ?? nested['reminder_type'] ?? '')
        .toString()
        .trim()
        .toLowerCase();
    final body = (data['body'] ??
            data['message'] ??
            nested['body'] ??
            nested['message'] ??
            '')
        .toString()
        .trim()
        .toLowerCase();
    final isTaskNotification =
        (module?.contains('task') ?? false) ||
        title.contains('task') ||
        body.contains('task');

    // Task notifications may arrive with different module names from older
    // backend versions. Use the notification content as a safe fallback.
    if (isTaskNotification && (user.isAdmin || auth.isFaculty)) {
      return AppRoutes.facultyTasks;
    }

    // Test Batch edit approval requests must open the dedicated review screen.
    if (user.isAdmin && (
      module == 'record-edit-request' ||
      module == 'test-batch-edit-request' ||
      data['notification_type']?.toString().toLowerCase() == 'test_batch_edit_request' ||
      nested['notification_type']?.toString().toLowerCase() == 'test_batch_edit_request'
    )) {
      return AppRoutes.testBatchEditRequests;
    }

    // Admins (IG001/IG002 or backend role=admin) use admin destinations.
    // Keep this before the faculty branch because admin accounts also use the
    // existing staff notification-token and route infrastructure.
    if (user.isAdmin) {
      switch (module) {
        case 'test-batch-admin-test':
        case 'test-batch-registration-status':
        case 'test-batch-admin-registration':
        case 'test-batch':
        case 'test-batch-student-test':
        case 'test-batch-registration':
        case 'test-registration':
        case 'test-batch-test':
        case 'test':
        case 'tests':
        case 'test-schedule':
        case 'posted-test':
        case 'test-reminder':
          return AppRoutes.testBatchStudentStatus;
        case 'task':
        case 'tasks':
          return AppRoutes.facultyTasks;
        case 'profile':
        case 'dashboard':
        case 'attendance':
        case 'marks':
        case 'mark':
          return AppRoutes.facultyProfile;
        case 'faculty-notification':
        case 'faculty-notifications':
        case 'notifications':
        default:
          return AppRoutes.facultyNotifications;
      }
    }

    // When faculty taps an approved Test Batch edit notification, open
    // the exact data-entry section they were given permission to edit.
    // Declined requests and all other notifications keep their normal routing.
    if (auth.isFaculty) {
      final notificationType = (data['notification_type'] ??
              nested['notification_type'] ?? '')
          .toString()
          .trim()
          .toLowerCase();
      final recordType = (data['record_type'] ?? nested['record_type'] ?? '')
          .toString()
          .trim()
          .toLowerCase();
      if (notificationType == 'test_batch_edit_approved') {
        if (recordType == 'marks') return AppRoutes.testBatchEnterMarks;
        if (recordType == 'attendance') return AppRoutes.testBatchEnterAttendance;
      }
    }

    // Faculty notifications must never be routed into student pages.
    if (auth.isFaculty) {
      switch (module) {
        case 'test-batch-admin-test':
        case 'test-batch-admin-registration':
        case 'test-batch':
          return AppRoutes.testBatchAdminTests;
        case 'faculty-notification':
        case 'faculty-notifications':
        case 'notifications':
          return AppRoutes.facultyNotifications;
        case 'tasks':
        case 'task':
          return AppRoutes.facultyTasks;
        case 'attendance':
        case 'marks':
        case 'mark':
        case 'test':
        case 'tests':
        case 'test-reminder':
        case 'test-schedule':
        case 'profile':
          return AppRoutes.facultyProfile;
        default:
          // Faculty push notifications without a recognized feature should
          // still land in their own notification centre, not a student route.
          return AppRoutes.facultyNotifications;
      }
    }

    if (auth.isTestBatchStudent) {
      // Test Batch reminder payloads may use a broad module name such as
      // "test-batch" while the notification title identifies it as a reminder.
      if (title.contains('test reminder') ||
          reminderType.contains('test') ||
          module == 'test-batch') {
        return AppRoutes.testBatchRegistration;
      }

      switch (module) {
        // Load the Test Batch dashboard first so its provider has the
        // student's registrations/subjects before opening the summary page.
        case 'attendance':
        case 'test-batch-attendance':
          return '${AppRoutes.testBatchDashboard}?open=attendance';
        case 'marks':
        case 'mark':
        case 'test-batch-marks':
          return '${AppRoutes.testBatchDashboard}?open=marks';
        case 'test-batch-student-test':
        case 'test-batch-registration':
        case 'test-registration':
        case 'test-batch-test':
        case 'test':
        case 'tests':
        case 'test-schedule':
        case 'posted-test':
        case 'test-reminder':
          return AppRoutes.testBatchRegistration;
        case 'profile':
        case 'dashboard':
          return AppRoutes.testBatchDashboard;
        default:
          return null;
      }
    }

    if (auth.isRegularStudent) {
      // A general test reminder is intended to bring the student to their
      // dashboard/profile; explicit schedule updates open the schedule page.
      if (module == 'test-reminder' ||
          title.contains('test reminder') ||
          reminderType == 'student_1_day') {
        return AppRoutes.studentDashboard;
      }

      switch (module) {
        case 'profile':
        case 'dashboard':
          return AppRoutes.studentDashboard;
        case 'attendance':
          return AppRoutes.studentAttendance;
        case 'marks':
        case 'mark':
          return AppRoutes.studentMarks;
        case 'test':
        case 'tests':
        case 'test-schedule':
        case 'posted-test':
          return AppRoutes.studentTestSchedule;
        case 'fee':
        case 'fees':
          return AppRoutes.studentFee;
        case 'useful-link':
        case 'useful-links':
          return AppRoutes.studentUsefulLinks;
        case 'request-pdf':
          return AppRoutes.studentRequestPdf;
        // Never send a regular student into isolated Test Batch screens.
        case 'test-batch-admin-test':
        case 'test-batch-admin-registration':
        case 'test-batch-student-test':
        case 'test-batch-registration':
          return AppRoutes.studentDashboard;
        default:
          return null;
      }
    }

    return null;
  }

  void _openPendingRouteIfReady() {
    final data = _pendingNotificationData;
    final router = _router;
    final authProvider = _authProvider;

    if (data == null || router == null || authProvider == null) {
      debugPrint('[PushTap] waiting for prerequisites: payload=${data != null}, router=${router != null}, authProvider=${authProvider != null}');
      return;
    }
    if (!authProvider.isInitialized || !authProvider.isLoggedIn) {
      debugPrint('[PushTap] waiting for auth: initialized=${authProvider.isInitialized}, loggedIn=${authProvider.isLoggedIn}');
      return;
    }

    debugPrint('[PushTap] resolving route; faculty=${authProvider.isFaculty}, admin=${authProvider.user?.isAdmin}, student=${authProvider.isStudent}');
    final route = _routeForPayload(data);
    debugPrint('[PushTap] resolved destination route=$route');
    if (route == null) {
      debugPrint(
        'Notification tap ignored for role/module: '
        '${data['module_name'] ?? data['module'] ?? data['type']}',
      );
      _pendingNotificationData = null;
      return;
    }

    final userId = authProvider.user?.id.trim();
    final module = (data['module_name'] ?? data['module'] ?? data['type'])
        ?.toString()
        .trim()
        .toLowerCase()
        .replaceAll('_', '-')
        .replaceAll(' ', '-');
    final isOverdueTask = (module?.contains('overdue') ?? false) ||
        (data['notification_type']?.toString().toLowerCase().contains('overdue') ?? false);
    final taskId = data['task_id'] ?? data['taskId'];
    final queryParameters = <String, String>{
      if (userId != null && userId.isNotEmpty) 'roll': userId,
      if (route == AppRoutes.facultyTasks && isOverdueTask) 'filter': 'Overdue',
      if (route == AppRoutes.facultyTasks && taskId != null && taskId.toString().isNotEmpty)
        'taskId': taskId.toString(),
    };
    // Some notification destinations include their own query parameters
    // (for example /test-batch/dashboard?open=marks). Parse the route first
    // so '?' is kept as a query separator instead of being encoded as %3F.
    final routeUri = Uri.parse(route);
    final destinationQuery = <String, String>{
      ...routeUri.queryParameters,
      ...queryParameters,
    };
    final destination = routeUri
        .replace(
          queryParameters:
              destinationQuery.isEmpty ? null : destinationQuery,
        )
        .toString();

    _pendingNotificationData = null;
    debugPrint('[PushTap] navigating to $destination');
    // Push notification destinations onto the current navigation stack.
    // router.go() replaces the stack, which removes the role dashboard and
    // leaves feature pages without a working Back destination.
    router.push(destination);
  }
}
