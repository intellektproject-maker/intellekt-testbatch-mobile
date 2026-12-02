import 'package:dio/dio.dart';

import '../../core/api/api_client.dart';

class TestBatchRegistrationService {
  static final Dio _dio = ApiClient().dio;

  static Future<List<Map<String, dynamic>>> getTests(String rollNo) async {
    try {
      final response = await _dio.get(
        '/test-batch/subject-tests/student/${Uri.encodeComponent(rollNo.trim().toUpperCase())}',
      );
      final data = response.data;
      final raw = data is Map ? data['tests'] : data;
      if (raw is! List) throw Exception('Invalid subject test schedule response.');
      return raw.whereType<Map>().map((item) {
        final test = Map<String, dynamic>.from(item);
        return {
          ...test,
          'new_rule': true,
          'application_open_date': test['test_date_from'],
          'application_close_date': test['test_date_to'],
          'is_registered': test['is_registered'] == true,
          'registered_writing_date': test['registered_test_date'],
          'registered_at': test['registered_at'],
          'registered_slot_start': test['registered_slot_start'],
          'registered_slot_end': test['registered_slot_end'],
        };
      }).toList();
    } on DioException catch (e) {
      throw Exception(_message(e, 'Unable to load available subject-based tests.'));
    }
  }

  static Future<Map<String, dynamic>> register({
    required String rollNo,
    required String testCode,
    required String writingDate,
    required String slotStart,
    required String slotEnd,
  }) async {
    try {
      final response = await _dio.post(
        '/test-batch/register-test-slot',
        data: {
          'roll_no': rollNo.trim().toUpperCase(),
          'test_code': testCode.trim().toUpperCase(),
          'writing_date': writingDate,
          'slot_start': slotStart,
          'slot_end': slotEnd,
        },
      );

      if (response.data is Map) {
        return Map<String, dynamic>.from(response.data);
      }

      throw Exception('Invalid registration response.');
    } on DioException catch (e) {
      throw Exception(_message(e, 'Unable to register for this test.'));
    }
  }

  static Future<Map<String, dynamic>> registerSubjectTest({
    required String rollNo,
    required String testCode,
    required String testDate,
    required String slotStart,
    required String slotEnd,
  }) async {
    try {
      final response = await _dio.post(
        '/test-batch/subject-tests/${Uri.encodeComponent(testCode.trim().toUpperCase())}/register',
        data: {
          'roll_no': rollNo.trim().toUpperCase(),
          'test_date': testDate,
          'slot_start': slotStart,
          'slot_end': slotEnd,
        },
      );
      if (response.data is Map) return Map<String, dynamic>.from(response.data);
      throw Exception('Invalid subject test registration response.');
    } on DioException catch (e) {
      throw Exception(_message(e, 'Unable to register for this test.'));
    }
  }

  static String _message(DioException error, String fallback) {
    final data = error.response?.data;
    if (data is Map && data['error'] != null) {
      return data['error'].toString();
    }
    return fallback;
  }
}
