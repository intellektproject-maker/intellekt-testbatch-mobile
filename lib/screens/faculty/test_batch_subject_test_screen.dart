import 'package:dio/dio.dart';
import 'package:flutter/material.dart';

import '../../core/api/api_client.dart';
import '../../core/constants/colors.dart';

class TestBatchSubjectTestScreen extends StatefulWidget {
  final ApiClient api;
  final String adminId;
  const TestBatchSubjectTestScreen({
    super.key,
    required this.api,
    required this.adminId,
  });

  @override
  State<TestBatchSubjectTestScreen> createState() =>
      _TestBatchSubjectTestScreenState();
}

class _TestBatchSubjectTestScreenState extends State<TestBatchSubjectTestScreen>
    with SingleTickerProviderStateMixin {
  late final TabController _tabs;
  final _formKey = GlobalKey<FormState>();
  final _code = TextEditingController();
  final _marks = TextEditingController();
  final _className = TextEditingController();
  final _board = TextEditingController();
  final _portion = TextEditingController();
  final _durationHours = TextEditingController();

  String? _subject;
  String? _editingCode;
  DateTimeRange? _dateRange;
  DateTimeRange? _registrationRange;
  List<Map<String, dynamic>> _postedTests = [];
  List<Map<String, String>> _classOptions = [];
  String? _classLoadError;
  bool _loadingClasses = false;
  bool _loadingTests = false;
  bool _saving = false;
  String? _error;
  String? _message;
  String? _filterSubject;
  String? _filterClass;
  String? _filterBoard;

  List<String> _distinctTestValues(String key) => _postedTests
      .map((test) => test[key]?.toString().trim() ?? '')
      .where((value) => value.isNotEmpty && value != '-')
      .toSet()
      .toList()
    ..sort((a, b) => a.compareTo(b));

  List<Map<String, dynamic>> get _filteredPostedTests => _postedTests.where((test) {
        final subject = (test['subject_name'] ?? '').toString().trim();
        final className = (test['class'] ?? test['class_name'] ?? '').toString().trim();
        final board = (test['board'] ?? '').toString().trim();
        return (_filterSubject == null || subject == _filterSubject) &&
            (_filterClass == null || className == _filterClass) &&
            (_filterBoard == null || board == _filterBoard);
      }).toList();

  Future<String?> _chooseSearchFilter(String title, List<String> options, String? current) async {
    String? selected = current;
    String queryText = '';
    final result = await showDialog<String>(
      context: context,
      builder: (dialogContext) => StatefulBuilder(
        builder: (context, setDialogState) {
          final query = queryText.trim().toLowerCase();
          final matches = options.where((option) => option.toLowerCase().contains(query)).toList();
          return AlertDialog(
            title: Text('Select $title'),
            content: SizedBox(
              width: double.maxFinite,
              height: 360,
              child: Column(
                children: [
                  TextField(
                    autofocus: false,
                    decoration: InputDecoration(
                      hintText: 'Search $title',
                      prefixIcon: const Icon(Icons.search),
                      suffixIcon: queryText.isEmpty
                          ? null
                          : IconButton(
                              icon: const Icon(Icons.clear),
                              onPressed: () => setDialogState(() => queryText = ''),
                            ),
                      border: const OutlineInputBorder(),
                    ),
                    onChanged: (value) => setDialogState(() => queryText = value),
                  ),
                  const SizedBox(height: 8),
                  Expanded(
                    child: ListView(
                      children: [
                        ListTile(
                          title: const Text('All'),
                          trailing: selected == null ? const Icon(Icons.check, color: AppColors.primary) : null,
                          onTap: () => Navigator.pop(dialogContext, ''),
                        ),
                        ...matches.map((option) => ListTile(
                              title: Text(option),
                              trailing: selected == option ? const Icon(Icons.check, color: AppColors.primary) : null,
                              onTap: () => Navigator.pop(dialogContext, option),
                            )),
                        if (matches.isEmpty)
                          const Padding(
                            padding: EdgeInsets.all(16),
                            child: Text('No matching options'),
                          ),
                      ],
                    ),
                  ),
                ],
              ),
            ),
            actions: [
              TextButton(onPressed: () => Navigator.pop(dialogContext), child: const Text('Cancel')),
            ],
          );
        },
      ),
    );
    return result;
  }

  Widget _filterDropdown({
    required String title,
    required String? value,
    required List<String> options,
    required ValueChanged<String?> onSelected,
  }) {
    return OutlinedButton(
      style: OutlinedButton.styleFrom(
        alignment: Alignment.centerLeft,
        padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 14),
      ),
      onPressed: options.isEmpty
          ? null
          : () async {
              final picked = await _chooseSearchFilter(title, options, value);
              if (picked != null) onSelected(picked.isEmpty ? null : picked);
            },
      child: Row(
        children: [
          Expanded(
            child: Text(
              value ?? title,
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
              style: TextStyle(color: value == null ? AppColors.textSecondary : AppColors.primary),
            ),
          ),
          const Icon(Icons.arrow_drop_down),
        ],
      ),
    );
  }

  Widget _postedTestFilters() {
    final subjects = _distinctTestValues('subject_name');
    final classes = _distinctTestValues('class');
    final boards = _postedTests.where((test) {
      final subject = (test['subject_name'] ?? '').toString().trim();
      final className = (test['class'] ?? test['class_name'] ?? '').toString().trim();
      return (_filterSubject == null || subject == _filterSubject) &&
          (_filterClass == null || className == _filterClass);
    }).map((test) => (test['board'] ?? '').toString().trim())
      .where((value) => value.isNotEmpty && value != '-')
      .toSet()
      .toList()
      ..sort((a, b) => a.compareTo(b));
    return Card(
      color: AppColors.surface,
      child: Padding(
        padding: const EdgeInsets.all(12),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            const Text('Filter posted tests', style: TextStyle(fontWeight: FontWeight.w800, color: AppColors.primary)),
            const SizedBox(height: 8),
            _filterDropdown(
              title: 'Subject',
              value: _filterSubject,
              options: subjects,
              onSelected: (value) => setState(() {
                _filterSubject = value;
                _filterClass = null;
                _filterBoard = null;
              }),
            ),
            const SizedBox(height: 8),
            _filterDropdown(
              title: 'Class',
              value: _filterClass,
              options: classes,
              onSelected: (value) => setState(() {
                _filterClass = value;
                _filterBoard = null;
              }),
            ),
            const SizedBox(height: 8),
            _filterDropdown(
              title: 'Board',
              value: _filterBoard,
              options: boards,
              onSelected: (value) => setState(() {
                _filterBoard = value;
              }),
            ),
            Align(
              alignment: Alignment.centerRight,
              child: TextButton.icon(
                onPressed: _filterSubject == null && _filterClass == null && _filterBoard == null
                    ? null
                    : () => setState(() {
                          _filterSubject = null;
                          _filterClass = null;
                          _filterBoard = null;
                        }),
                icon: const Icon(Icons.filter_alt_off_outlined),
                label: const Text('Clear filters'),
              ),
            ),
          ],
        ),
      ),
    );
  }

  @override
  void initState() {
    super.initState();
    _tabs = TabController(length: 2, vsync: this);
    _loadPostedTests();
    _loadClasses();
  }

  @override
  void dispose() {
    _tabs.dispose();
    for (final controller in [
      _code, _marks, _className, _board, _portion, _durationHours,
    ]) {
      controller.dispose();
    }
    super.dispose();
  }

  void _setSubject(String? selected) {
    if (selected == null) return;
    setState(() {
      if (_subject != selected) {
        _dateRange = null;
        _registrationRange = null;
      }
      _subject = selected;
      _error = null;
      _message = null;
    });
  }

  String _date(DateTime value) =>
      '${value.year.toString().padLeft(4, '0')}-'
      '${value.month.toString().padLeft(2, '0')}-'
      '${value.day.toString().padLeft(2, '0')}';

  String _dateLabel(DateTime? value) {
    if (value == null) return 'Choose date';
    return '${value.day.toString().padLeft(2, '0')}/'
        '${value.month.toString().padLeft(2, '0')}/${value.year}';
  }

  String _display(dynamic value) {
    if (value == null || value.toString().trim().isEmpty) return '-';
    return value.toString();
  }

  Future<void> _pickDateRange() async {
    final now = DateTime.now();
    final initial = _dateRange ?? DateTimeRange(
      start: DateTime(now.year, now.month, now.day),
      end: DateTime(now.year, now.month, now.day).add(const Duration(days: 7)),
    );
    final picked = await showDateRangePicker(
      context: context,
      locale: const Locale('en', 'GB'),
      firstDate: DateTime(2020),
      lastDate: DateTime(2100),
      initialDateRange: initial,
      helpText: 'Mathematics test date range',
      saveText: 'Set range',
    );
    if (picked != null && mounted) setState(() => _dateRange = picked);
  }

  Future<void> _pickRegistrationRange() async {
    final now = DateTime.now();
    final initial = _registrationRange ?? DateTimeRange(
      start: DateTime(now.year, now.month, now.day),
      end: DateTime(now.year, now.month, now.day).add(const Duration(days: 7)),
    );
    final picked = await showDateRangePicker(
      context: context,
      locale: const Locale('en', 'GB'),
      firstDate: DateTime(2020),
      lastDate: DateTime(2100),
      initialDateRange: initial,
      helpText: 'Registration opening and closing dates',
      saveText: 'Set registration period',
    );
    if (picked != null && mounted) setState(() => _registrationRange = picked);
  }

  void _startNewTest() {
    setState(() {
      _editingCode = null;
      _code.clear();
      _marks.clear();
      _className.clear();
      _board.clear();
      _portion.clear();
      _durationHours.clear();
      _dateRange = null;
      _registrationRange = null;
      _message = null;
      _error = null;
    });
  }

  void _editTest(Map<String, dynamic> test) {
    final subject = _display(test['subject_name']);
    setState(() {
      _editingCode = _display(test['test_code']);
      _subject = subject;
      _code.text = _display(test['test_code']) == '-' ? '' : _display(test['test_code']);
      _marks.text = _display(test['total_marks']) == '-' ? '' : _display(test['total_marks']);
      _className.text = _display(test['class']) == '-' ? '' : _display(test['class']);
      _board.text = _display(test['board']) == '-' ? '' : _display(test['board']);
      _portion.text = _display(test['portion']) == '-' ? '' : _display(test['portion']);
      _durationHours.text = _display(test['duration_hours']) == '-' ? '' : _display(test['duration_hours']);
      final from = DateTime.tryParse(test['test_date_from']?.toString() ?? '');
      final to = DateTime.tryParse(test['test_date_to']?.toString() ?? '');
      _dateRange = from != null && to != null ? DateTimeRange(start: from, end: to) : null;
      final registrationFrom = DateTime.tryParse(test['registration_open_date']?.toString() ?? '');
      final registrationTo = DateTime.tryParse(test['registration_close_date']?.toString() ?? '');
      _registrationRange = subject == 'Physics' && registrationFrom != null && registrationTo != null
          ? DateTimeRange(start: registrationFrom, end: registrationTo)
          : null;
      _error = null;
      _message = null;
    });
    _tabs.animateTo(0);
  }

  Future<void> _saveTest() async {
    if (!_formKey.currentState!.validate()) return;
    if (_subject == 'Mathematics' && _dateRange == null) {
      setState(() => _error = 'Choose the Mathematics test date range.');
      return;
    }
    if (_subject == 'Physics' && _registrationRange == null) {
      setState(() => _error = 'Choose the Physics registration period.');
      return;
    }
    final marks = num.tryParse(_marks.text.trim());
    final hours = num.tryParse(_durationHours.text.trim());
    if (marks == null || marks <= 0 || hours == null || hours <= 0) {
      setState(() => _error = 'Marks and duration must be positive numbers.');
      return;
    }

    setState(() {
      _saving = true;
      _error = null;
      _message = null;
    });
    final payload = <String, dynamic>{
      'adminId': widget.adminId,
      'test_code': _code.text.trim().toUpperCase(),
      // Send explicit aliases so the independent API can accept either
      // subject/class naming convention without relying on dashboard fields.
      'subject': _subject,
      'subject_name': _subject,
      'selected_subject': _subject,
      'total_marks': marks,
      'class': _className.text.trim(),
      'class_name': _className.text.trim(),
      'board': _board.text.trim(),
      'portions': _portion.text.trim(),
      'portion': _portion.text.trim(),
      'duration_hours': hours,
      'durationHours': hours,
      'test_date_from': _subject == 'Mathematics' ? _date(_dateRange!.start) : null,
      'test_date_to': _subject == 'Mathematics' ? _date(_dateRange!.end) : null,
      // Mathematics registration opens on the posting date and closes
      // automatically one day before the selected test date range begins.
      // Physics keeps its existing manually selected registration period.
      'registration_open_date': _subject == 'Mathematics'
          ? _date(DateTime.now())
          : _date(_registrationRange!.start),
      'registration_close_date': _subject == 'Mathematics'
          ? _date(_dateRange!.start.subtract(const Duration(days: 1)))
          : _date(_registrationRange!.end),
    };

    try {
      final response = _editingCode == null
          ? await widget.api.post('/test-batch/subject-tests', data: payload)
          : await widget.api.put(
              '/test-batch/subject-tests/${Uri.encodeComponent(_editingCode!)}',
              data: payload,
            );
      if (!mounted) return;
      final responseMessage = response.data is Map
          ? response.data['message']?.toString()
          : null;
      final successText = responseMessage ??
          (_editingCode == null ? 'Test posted successfully.' : 'Test updated successfully.');
      _startNewTest();
      setState(() => _message = successText);
      await _loadPostedTests();
      _tabs.animateTo(1);
    } catch (error) {
      if (!mounted) return;
      final detail = error is DioException && error.response?.data is Map
          ? error.response?.data['error']?.toString()
          : null;
      final notFound = error is DioException && error.response?.statusCode == 404;
      setState(() => _error = notFound
          ? "The independent Test Batch backend does not have this route yet. Redeploy this project's own server service and verify API_BASE_URL points to its public backend domain."
          : detail ?? error.toString().replaceFirst('Exception: ', ''));
    } finally {
      if (mounted) setState(() => _saving = false);
    }
  }

  List<String> get _availableClasses => _classOptions
      .map((item) => item['class'] ?? '')
      .where((value) => value.trim().isNotEmpty)
      .toSet()
      .toList()
    ..sort((a, b) => a.compareTo(b));

  List<String> get _availableBoards => _classOptions
      .where((item) => item['class'] == _className.text.trim())
      .map((item) => item['board'] ?? '')
      .where((value) => value.trim().isNotEmpty)
      .toSet()
      .toList()
    ..sort();

  Future<void> _loadClasses() async {
    if (mounted) setState(() { _loadingClasses = true; _classLoadError = null; });
    try {
      final response = await widget.api.get('/classes');
      final raw = response.data is Map ? response.data['classes'] : response.data;
      final rows = raw is List ? raw : <dynamic>[];
      final options = rows.whereType<Map>().map((item) {
        final classValue = (item['class'] ?? item['class_name'] ?? '').toString().trim();
        final boardValue = (item['board'] ?? '').toString().trim();
        return <String, String>{'class': classValue, 'board': boardValue};
      }).where((item) => item['class']!.isNotEmpty && item['board']!.isNotEmpty).toList();
      if (!mounted) return;
      setState(() {
        _classOptions = options;
        _loadingClasses = false;
        if (_className.text.isNotEmpty && !_availableClasses.contains(_className.text)) {
          _className.clear();
          _board.clear();
        }
        if (_board.text.isNotEmpty && !_availableBoards.contains(_board.text)) {
          _board.clear();
        }
      });
    } catch (error) {
      if (!mounted) return;
      setState(() {
        _loadingClasses = false;
        _classLoadError = 'Could not load classes from the student database. Retry.';
      });
    }
  }

  Widget _classDropdown() {
    final classes = _availableClasses;
    final selected = classes.contains(_className.text) ? _className.text : null;
    return Padding(
      padding: const EdgeInsets.only(bottom: 12),
      child: DropdownButtonFormField<String>(
        value: selected,
        decoration: InputDecoration(
          labelText: 'Class',
          border: const OutlineInputBorder(),
          filled: true,
          fillColor: AppColors.surface,
          // Keep the standard dropdown arrow visible. Only show a spinner
          // while class options are loading; do not replace the dropdown icon
          // with a retry/refresh action.
          suffixIcon: _loadingClasses
              ? const Padding(
                  padding: EdgeInsets.all(12),
                  child: SizedBox(
                    width: 18,
                    height: 18,
                    child: CircularProgressIndicator(strokeWidth: 2),
                  ),
                )
              : null,
        ),
        items: classes.map((value) => DropdownMenuItem(value: value, child: Text(value))).toList(),
        onChanged: _loadingClasses || classes.isEmpty ? null : (value) {
          if (value == null) return;
          setState(() {
            _className.text = value;
            if (!_availableBoards.contains(_board.text)) _board.clear();
          });
        },
        validator: (value) => value == null || value.isEmpty ? 'Select class' : null,
      ),
    );
  }

  Widget _boardDropdown() {
    final boards = _availableBoards;
    final selected = boards.contains(_board.text) ? _board.text : null;
    return Padding(
      padding: const EdgeInsets.only(bottom: 12),
      child: DropdownButtonFormField<String>(
        value: selected,
        decoration: const InputDecoration(
          labelText: 'Board',
          border: OutlineInputBorder(),
          filled: true,
        ),
        items: boards.map((value) => DropdownMenuItem(value: value, child: Text(value))).toList(),
        onChanged: boards.isEmpty ? null : (value) {
          if (value != null) setState(() => _board.text = value);
        },
        validator: (value) => value == null || value.isEmpty ? 'Select board' : null,
      ),
    );
  }

  Future<void> _loadPostedTests() async {
    setState(() => _loadingTests = true);
    try {
      final response = await widget.api.get(
        '/test-batch/subject-tests',
        queryParameters: {'adminId': widget.adminId},
      );
      final raw = response.data is Map ? response.data['tests'] : response.data;
      final tests = raw is List
          ? raw.whereType<Map>().map((item) => Map<String, dynamic>.from(item)).toList()
          : <Map<String, dynamic>>[];
      if (!mounted) return;
      setState(() {
        _postedTests = tests;
        _loadingTests = false;
      });
    } catch (error) {
      if (!mounted) return;
      setState(() {
        _loadingTests = false;
        _error = error.toString().replaceFirst('Exception: ', '');
      });
    }
  }

  Widget _textField({
    required TextEditingController controller,
    required String label,
    String? Function(String?)? validator,
    TextInputType? keyboardType,
    bool enabled = true,
    TextCapitalization capitalization = TextCapitalization.none,
    int maxLines = 1,
  }) {
    return Padding(
      padding: const EdgeInsets.only(bottom: 12),
      child: TextFormField(
        controller: controller,
        enabled: enabled,
        keyboardType: keyboardType,
        textCapitalization: capitalization,
        maxLines: maxLines,
        decoration: InputDecoration(
          labelText: label,
          border: const OutlineInputBorder(),
          filled: true,
          fillColor: AppColors.surface,
        ),
        validator: validator ?? (value) =>
            value == null || value.trim().isEmpty ? 'Required' : null,
      ),
    );
  }

  Widget _createForm() {
    return ListView(
      padding: const EdgeInsets.all(16),
      children: [
        Card(
          color: AppColors.surface,
          child: Padding(
            padding: const EdgeInsets.all(16),
            child: Form(
              key: _formKey,
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  Row(
                    children: [
                      const Expanded(
                        child: Text(
                          'Test details',
                          style: TextStyle(fontSize: 19, fontWeight: FontWeight.w800, color: AppColors.primary),
                        ),
                      ),
                      SizedBox(
                        width: 170,
                        child: DropdownButtonFormField<String>(
                          value: _subject,
                          isExpanded: true,
                          decoration: const InputDecoration(
                            labelText: 'Subject',
                            border: OutlineInputBorder(),
                            contentPadding: EdgeInsets.symmetric(horizontal: 10, vertical: 8),
                          ),
                          items: const [
                            DropdownMenuItem(value: 'Mathematics', child: Text('Mathematics')),
                            DropdownMenuItem(value: 'Physics', child: Text('Physics')),
                          ],
                          onChanged: _editingCode == null ? _setSubject : null,
                          validator: (value) => value == null ? 'Select subject' : null,
                        ),
                      ),
                    ],
                  ),
                  _textField(
                    controller: _code,
                    label: 'Unique test code',
                    enabled: _editingCode == null,
                    capitalization: TextCapitalization.characters,
                  ),
                  _textField(
                    controller: _marks,
                    label: 'Total marks',
                    keyboardType: const TextInputType.numberWithOptions(decimal: true),
                    validator: (value) {
                      final number = num.tryParse(value?.trim() ?? '');
                      return number == null || number <= 0 ? 'Enter valid total marks' : null;
                    },
                  ),
                  _classDropdown(),
                  if (_classLoadError != null) ...[
                    Text(_classLoadError!, style: TextStyle(color: Colors.red.shade700)),
                    Align(alignment: Alignment.centerLeft, child: TextButton(onPressed: _loadClasses, child: const Text('Retry loading classes'))),
                  ],
                  _boardDropdown(),
                  _textField(
                    controller: _portion,
                    label: 'Portions',
                    maxLines: 3,
                  ),
                  _textField(
                    controller: _durationHours,
                    label: 'Duration (hours)',
                    keyboardType: const TextInputType.numberWithOptions(decimal: true),
                    validator: (value) {
                      final number = num.tryParse(value?.trim() ?? '');
                      return number == null || number <= 0 ? 'Enter duration in hours' : null;
                    },
                  ),
                  if (_subject == 'Mathematics' && _dateRange != null)
                    Padding(
                      padding: const EdgeInsets.only(bottom: 10),
                      child: Text(
                        'Registration period: ${_dateLabel(DateTime.now())} - ${_dateLabel(_dateRange!.start.subtract(const Duration(days: 1)))} (automatic)',
                        style: const TextStyle(color: AppColors.textSecondary),
                      ),
                    ),
                  if (_subject == 'Physics') ...[
                    OutlinedButton.icon(
                      onPressed: _pickRegistrationRange,
                      icon: const Icon(Icons.event_available_outlined),
                      label: Text(_registrationRange == null
                          ? 'Choose registration period (From - To)'
                          : 'Registration: ${_dateLabel(_registrationRange!.start)} - ${_dateLabel(_registrationRange!.end)}'),
                    ),
                    const SizedBox(height: 10),
                  ],
                  if (_subject == 'Mathematics') ...[
                    OutlinedButton.icon(
                      onPressed: _pickDateRange,
                      icon: const Icon(Icons.date_range_outlined),
                      label: Text(_dateRange == null
                          ? 'Choose test date range (From - To)'
                          : '${_dateLabel(_dateRange!.start)} - ${_dateLabel(_dateRange!.end)}'),
                    ),
                    const SizedBox(height: 10),
                  ],
                  if (_subject == 'Physics')
                    const Padding(
                      padding: EdgeInsets.only(bottom: 10),
                      child: Text('Physics tests do not require a date range. Students choose a date when registering.'),
                    ),
                  if (_error != null) _notice(_error!, true),
                  if (_message != null) _notice(_message!, false),
                  const SizedBox(height: 8),
                  FilledButton.icon(
                    onPressed: _saving ? null : _saveTest,
                    icon: _saving
                        ? const SizedBox(width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2))
                        : Icon(_editingCode == null ? Icons.publish_outlined : Icons.save_outlined),
                    label: Text(_saving ? 'Saving...' : _editingCode == null ? 'Post Test' : 'Save Changes'),
                  ),
                  if (_editingCode != null)
                    TextButton(
                      onPressed: _startNewTest,
                      child: const Text('Cancel edit'),
                    ),
                ],
              ),
            ),
          ),
        ),
      ],
    );
  }

  Future<void> _deleteTest(Map<String, dynamic> test) async {
    final code = _display(test['test_code']);
    if (code.isEmpty || code == '-') return;
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (dialogContext) => AlertDialog(
        title: const Text('Delete posted test?'),
        content: Text(
          'Delete test $code permanently? Its registrations, marks, attendance, and related edit requests will also be deleted. This cannot be undone.',
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(dialogContext, false),
            child: const Text('Cancel'),
          ),
          FilledButton(
            style: FilledButton.styleFrom(backgroundColor: Colors.red.shade700),
            onPressed: () => Navigator.pop(dialogContext, true),
            child: const Text('Delete'),
          ),
        ],
      ),
    );
    if (confirmed != true || !mounted) return;

    try {
      await widget.api.delete(
        '/test-batch/subject-tests/${Uri.encodeComponent(code)}',
      );
      if (!mounted) return;
      setState(() {
        _postedTests.removeWhere(
          (item) => _display(item['test_code']).toUpperCase() == code.toUpperCase(),
        );
      });
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text('Test $code and its related records were deleted.')),
      );
    } catch (error) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          content: Text('Unable to delete test: ${error.toString().replaceFirst('Exception: ', '')}'),
          backgroundColor: Colors.red.shade700,
        ),
      );
    }
  }

  Widget _postedTestsTab() {
    if (_loadingTests) return const Center(child: CircularProgressIndicator());
    final filteredTests = _filteredPostedTests;
    return RefreshIndicator(
      onRefresh: _loadPostedTests,
      child: ListView.separated(
        physics: const AlwaysScrollableScrollPhysics(),
        padding: const EdgeInsets.all(16),
        itemCount: filteredTests.length + 2,
        separatorBuilder: (_, __) => const SizedBox(height: 10),
        itemBuilder: (context, index) {
          if (index == 0) return _postedTestFilters();
          if (index == 1) {
            if (filteredTests.isEmpty) {
              return Padding(
                padding: const EdgeInsets.symmetric(vertical: 32),
                child: Text(
                  _postedTests.isEmpty ? 'No subject-based tests posted yet.' : 'No tests match the selected filters.',
                  textAlign: TextAlign.center,
                ),
              );
            }
            return Padding(
              padding: const EdgeInsets.symmetric(vertical: 4),
              child: Text('Showing ${filteredTests.length} of ${_postedTests.length} tests'),
            );
          }
          final test = filteredTests[index - 2];
          final subject = _display(test['subject_name']);
          final from = DateTime.tryParse(test['test_date_from']?.toString() ?? '');
          final to = DateTime.tryParse(test['test_date_to']?.toString() ?? '');
          return Card(
            color: AppColors.surface,
            child: Padding(
              padding: const EdgeInsets.all(14),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Row(
                    children: [
                      Expanded(
                        child: Text(
                          _display(test['test_code']),
                          style: const TextStyle(fontSize: 17, fontWeight: FontWeight.w800, color: AppColors.primary),
                        ),
                      ),
                      TextButton.icon(
                        onPressed: () => _editTest(test),
                        icon: const Icon(Icons.edit_outlined, size: 18),
                        label: const Text('Edit'),
                      ),
                      IconButton(
                        tooltip: 'Delete test',
                        onPressed: () => _deleteTest(test),
                        icon: Icon(Icons.delete_outline, color: Colors.red.shade700),
                      ),
                    ],
                  ),
                  Text(subject, style: const TextStyle(fontWeight: FontWeight.w700)),
                  const SizedBox(height: 8),
                  _detail('Class / Board', '${_display(test['class'])} • ${_display(test['board'])}'),
                  _detail('Total marks', _display(test['total_marks'])),
                  _detail('Duration', '${_display(test['duration_hours'])} hours'),
                  _detail('Portions', _display(test['portion'])),
                  if (subject == 'Mathematics')
                    _detail('Date range', '${_dateLabel(from)} - ${_dateLabel(to)}'),
                  _detail(
                    'Registration period',
                    subject == 'Mathematics'
                        ? '${_display(test['registration_open_date'])} - ${_display(test['test_date_from']) != '-' ? _dateLabel(DateTime.tryParse(test['test_date_from']?.toString() ?? '')?.subtract(const Duration(days: 1))) : '-'} (automatic)'
                        : '${_display(test['registration_open_date'])} - ${_display(test['registration_close_date'])}',
                  ),
                  _detail('Registrations', _display(test['registration_count'])),
                ],
              ),
            ),
          );
        },
      ),
    );
  }

  Widget _detail(String label, String value) => Padding(
        padding: const EdgeInsets.only(bottom: 5),
        child: Text.rich(TextSpan(children: [
          TextSpan(text: '$label: ', style: const TextStyle(fontWeight: FontWeight.w700)),
          TextSpan(text: value),
        ])),
      );

  Widget _notice(String message, bool isError) => Container(
        margin: const EdgeInsets.only(bottom: 10),
        padding: const EdgeInsets.all(12),
        decoration: BoxDecoration(
          color: isError ? Colors.red.withValues(alpha: 0.08) : Colors.green.withValues(alpha: 0.08),
          borderRadius: BorderRadius.circular(10),
        ),
        child: Text(message, style: TextStyle(color: isError ? Colors.red.shade700 : Colors.green.shade700)),
      );

  @override
  Widget build(BuildContext context) => Column(
        children: [
          Material(
            color: AppColors.surface,
            child: TabBar(
              controller: _tabs,
              labelColor: AppColors.primary,
              unselectedLabelColor: AppColors.textSecondary,
              indicatorColor: AppColors.primary,
              tabs: const [
                Tab(icon: Icon(Icons.post_add_outlined), text: 'Post Test'),
                Tab(icon: Icon(Icons.view_list_outlined), text: 'Posted Tests'),
              ],
            ),
          ),
          Expanded(
            child: TabBarView(
              controller: _tabs,
              children: [_createForm(), _postedTestsTab()],
            ),
          ),
        ],
      );
}
