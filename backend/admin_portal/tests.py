from django.core.files.base import ContentFile
from django.test import TestCase, override_settings
from rest_framework.test import APIClient

from accounts.models import Account
from documents.models import Document
from family.models import Profile
from insurance.models import InsurancePolicy

from .models import AuditLog

ADMIN_PHONE = '+918962900701'


def _client(account):
    api = APIClient()
    api.force_authenticate(user=account)
    return api


def _items(response):
    """The rows, whether or not this endpoint paginates."""
    data = response.data
    return data['results'] if isinstance(data, dict) and 'results' in data else data


@override_settings(ADMIN_PHONE_NUMBERS=[ADMIN_PHONE])
class PatientRecordsTests(TestCase):
    """
    /api/admin/patients/{id}/documents/ and .../insurance/ — what one patient
    has uploaded, read from the patient's own page in the Admin Portal rather
    than from the platform-wide review queues those replaced.
    """

    def setUp(self):
        self.admin = Account.objects.create_user(ADMIN_PHONE, role=Account.Role.ADMIN)

        self.owner = Account.objects.create_user('+919100000201')
        self.profile = Profile.objects.create(account=self.owner, full_name='Asha', relation='self')

        self.document = Document.objects.create(
            profile=self.profile, title='Blood report', category='report',
            status=Document.Status.NEEDS_REVIEW, structured_data={'hospital': 'Apollo'},
        )
        self.document.file.save('blood.pdf', ContentFile(b'%PDF-1.4 test'), save=True)

        self.policy = InsurancePolicy.objects.create(
            profile=self.profile, insurer='Star Health', policy_number='SH-123',
            status=InsurancePolicy.Status.NEEDS_REVIEW,
        )

        # A second patient, to prove one patient's page never shows another's.
        other_account = Account.objects.create_user('+919100000202')
        self.other_profile = Profile.objects.create(
            account=other_account, full_name='Bina', relation='self'
        )
        Document.objects.create(
            profile=self.other_profile, title='Someone else’s scan', category='scan',
            status=Document.Status.NEEDS_REVIEW,
        )

    def test_a_patients_documents_and_policies_are_listed(self):
        api = _client(self.admin)

        documents = api.get(f'/api/admin/patients/{self.profile.id}/documents/')
        self.assertEqual(documents.status_code, 200, documents.content)
        self.assertEqual([d['title'] for d in documents.data], ['Blood report'])
        self.assertTrue(documents.data[0]['file'], 'the original must be openable')

        policies = api.get(f'/api/admin/patients/{self.profile.id}/insurance/')
        self.assertEqual(policies.status_code, 200, policies.content)
        self.assertEqual([p['policy_number'] for p in policies.data], ['SH-123'])

    def test_one_patients_page_never_shows_anothers_records(self):
        api = _client(self.admin)
        response = api.get(f'/api/admin/patients/{self.other_profile.id}/documents/')
        titles = [d['title'] for d in response.data]
        self.assertNotIn('Blood report', titles)

    def test_a_verified_copy_is_listed_too_and_marked_as_one(self):
        """
        The patient's own locker folds a copy under its original. Staff see
        both: this page exists to find the wrong file, and a second upload
        of it is exactly the kind of thing worth taking down.
        """
        Document.objects.create(
            profile=self.profile, title='Blood report (copy)', category='report',
            status=Document.Status.PROCESSED, duplicate_of=self.document,
        )
        response = _client(self.admin).get(f'/api/admin/patients/{self.profile.id}/documents/')
        rows = {d['title']: d for d in response.data}
        self.assertEqual(set(rows), {'Blood report', 'Blood report (copy)'})
        self.assertIsNone(rows['Blood report']['duplicate_of'])
        self.assertEqual(rows['Blood report (copy)']['duplicate_of'], self.document.id)

    def test_reading_a_patients_records_is_audited(self):
        api = _client(self.admin)
        api.get(f'/api/admin/patients/{self.profile.id}/documents/')
        api.get(f'/api/admin/patients/{self.profile.id}/insurance/')

        actions = list(AuditLog.objects.values_list('action', 'target_type'))
        self.assertIn(('view_patient_documents', 'patient_profile'), actions)
        self.assertIn(('view_patient_insurance', 'patient_profile'), actions)

    def test_a_patient_cannot_read_the_admin_endpoints(self):
        response = _client(self.owner).get(f'/api/admin/patients/{self.profile.id}/documents/')
        self.assertEqual(response.status_code, 403)

    def test_an_admin_whose_number_is_not_allow_listed_is_refused(self):
        stranger = Account.objects.create_user('+919100000299', role=Account.Role.ADMIN)
        response = _client(stranger).get(f'/api/admin/patients/{self.profile.id}/documents/')
        self.assertEqual(response.status_code, 403)

    def test_the_mobile_admin_app_can_still_approve(self):
        """
        The web portal no longer approves anything — staff can only take an
        upload down. PATCH stays because the mobile admin app still corrects
        extracted details and approves through it, and this is what would
        break if it went.
        """
        api = _client(self.admin)

        document = api.patch(
            f'/api/admin/documents/{self.document.id}/',
            {'structured_data': {'hospital': 'Apollo Chennai'}}, format='json',
        )
        self.assertEqual(document.status_code, 200, document.content)
        self.document.refresh_from_db()
        self.assertEqual(self.document.status, Document.Status.PROCESSED)
        self.assertEqual(self.document.structured_data['hospital'], 'Apollo Chennai')

        policy = api.patch(
            f'/api/admin/insurance-policies/{self.policy.id}/',
            {'insurer': 'Star Health Ltd', 'policy_number': 'SH-123'}, format='json',
        )
        self.assertEqual(policy.status_code, 200, policy.content)
        self.policy.refresh_from_db()
        self.assertEqual(self.policy.status, InsurancePolicy.Status.VALIDATED)
        self.assertEqual(self.policy.insurer, 'Star Health Ltd')


@override_settings(ADMIN_PHONE_NUMBERS=[ADMIN_PHONE])
class RemovalTests(TestCase):
    """
    Taking an upload down, and putting it back.

    Staff approve nothing: a patient confirms their own records. The one
    thing staff can do to someone's upload is remove it — the wrong file, an
    unreadable photo — and a removal never destroys anything.
    """

    def setUp(self):
        self.admin = Account.objects.create_user(ADMIN_PHONE, role=Account.Role.ADMIN)
        self.owner = Account.objects.create_user('+919100000401')
        self.profile = Profile.objects.create(account=self.owner, full_name='Asha', relation='self')

        self.document = Document.objects.create(
            profile=self.profile, title='Blurred scan', category='scan',
            status=Document.Status.PROCESSED,
            structured_data={'medicines': [{'name': 'Amoxicillin'}]},
        )
        self.document.file.save('scan.pdf', ContentFile(b'%PDF-1.4 scan'), save=True)

        self.policy = InsurancePolicy.objects.create(
            profile=self.profile, insurer='Star Health', policy_number='SH-500',
            status=InsurancePolicy.Status.VALIDATED,
        )

    # -- documents ----------------------------------------------------

    def test_a_removed_document_leaves_the_locker_but_is_kept(self):
        removal = _client(self.admin).post(
            f'/api/admin/documents/{self.document.id}/remove/',
            {'reason': 'Photo is too blurred to read'}, format='json',
        )
        self.assertEqual(removal.status_code, 200, removal.content)

        self.document.refresh_from_db()
        self.assertIsNotNone(self.document.removed_at)
        self.assertEqual(self.document.removed_by, self.admin)
        self.assertTrue(self.document.file, 'the file itself is never destroyed')

        locker = _client(self.owner).get(f'/api/documents/?profile_id={self.profile.id}')
        self.assertEqual([d['title'] for d in _items(locker)], [])

    def test_the_patient_is_told_which_upload_went_and_why(self):
        reason = 'Photo is too blurred to read, please send it again'
        _client(self.admin).post(
            f'/api/admin/documents/{self.document.id}/remove/',
            {'reason': reason}, format='json',
        )
        removed = _items(_client(self.owner).get(f'/api/documents/?profile_id={self.profile.id}&removed=1'))
        self.assertEqual([d['title'] for d in removed], ['Blurred scan'])
        self.assertEqual(removed[0]['removal_reason'], reason)

    def test_a_removal_must_say_why(self):
        response = _client(self.admin).post(
            f'/api/admin/documents/{self.document.id}/remove/', {'reason': '   '}, format='json',
        )
        self.assertEqual(response.status_code, 400)
        self.document.refresh_from_db()
        self.assertIsNone(self.document.removed_at, 'nothing is removed without a reason')

    def test_restoring_puts_it_back_in_the_locker(self):
        api = _client(self.admin)
        api.post(f'/api/admin/documents/{self.document.id}/remove/',
                 {'reason': 'Wrong file'}, format='json')
        restore = api.post(f'/api/admin/documents/{self.document.id}/restore/')
        self.assertEqual(restore.status_code, 200, restore.content)

        self.document.refresh_from_db()
        self.assertIsNone(self.document.removed_at)
        self.assertEqual(self.document.removal_reason, '')

        locker = _client(self.owner).get(f'/api/documents/?profile_id={self.profile.id}')
        self.assertEqual([d['title'] for d in _items(locker)], ['Blurred scan'])

    def test_what_a_removed_document_put_on_the_timeline_comes_down_with_it(self):
        from documents.derived import rebuild_derived_records
        from documents.models import TimelineEvent

        rebuild_derived_records(self.document)
        self.assertTrue(TimelineEvent.objects.filter(source_document=self.document).exists())

        _client(self.admin).post(
            f'/api/admin/documents/{self.document.id}/remove/',
            {'reason': 'Belongs to another patient'}, format='json',
        )
        self.assertFalse(
            TimelineEvent.objects.filter(source_document=self.document).exists(),
            'a document that was the wrong file should not still be on the timeline',
        )

    def test_a_removed_upload_does_not_block_sending_the_same_file_again(self):
        """
        The whole point of a removal is that a better copy follows. If the
        removed one still counted as "already in your locker", the person
        would upload again, be told it worked, and end up with nothing.
        """
        from documents.duplicates import find_exact_original

        self.document.file_sha256 = 'a' * 64
        self.document.save(update_fields=['file_sha256'])
        self.assertIsNotNone(find_exact_original(self.profile.id, 'a' * 64))

        _client(self.admin).post(f'/api/admin/documents/{self.document.id}/remove/',
                                 {'reason': 'Unreadable'}, format='json')
        self.assertIsNone(find_exact_original(self.profile.id, 'a' * 64))

    def test_staff_still_see_a_removed_upload_on_the_patients_page(self):
        api = _client(self.admin)
        api.post(f'/api/admin/documents/{self.document.id}/remove/',
                 {'reason': 'Unreadable'}, format='json')

        listing = api.get(f'/api/admin/patients/{self.profile.id}/documents/')
        self.assertEqual([d['title'] for d in listing.data], ['Blurred scan'])
        self.assertIsNotNone(listing.data[0]['removed_at'], 'marked, not hidden, so it stays restorable')
        self.assertEqual(listing.data[0]['removed_by_phone'], ADMIN_PHONE)

    def test_a_removal_is_audited_with_its_reason(self):
        _client(self.admin).post(f'/api/admin/documents/{self.document.id}/remove/',
                                 {'reason': 'Wrong patient'}, format='json')
        entry = AuditLog.objects.get(action='remove_document')
        self.assertEqual(entry.target_type, 'document')
        self.assertEqual(entry.target_id, str(self.document.id))
        self.assertEqual(entry.detail['reason'], 'Wrong patient')

    def test_a_patient_cannot_remove_an_upload(self):
        response = _client(self.owner).post(
            f'/api/admin/documents/{self.document.id}/remove/', {'reason': 'nope'}, format='json',
        )
        self.assertEqual(response.status_code, 403)
        self.document.refresh_from_db()
        self.assertIsNone(self.document.removed_at)

    # -- insurance ----------------------------------------------------

    def test_a_removed_policy_leaves_the_patients_list_and_says_why(self):
        removal = _client(self.admin).post(
            f'/api/admin/insurance-policies/{self.policy.id}/remove/',
            {'reason': 'This is a motor policy, not health'}, format='json',
        )
        self.assertEqual(removal.status_code, 200, removal.content)

        api = _client(self.owner)
        self.assertEqual(_items(api.get(f'/api/insurance/?profile_id={self.profile.id}')), [])
        removed = _items(api.get(f'/api/insurance/?profile_id={self.profile.id}&removed=1'))
        self.assertEqual([p['insurer'] for p in removed], ['Star Health'])
        self.assertEqual(removed[0]['removal_reason'], 'This is a motor policy, not health')

    def test_restoring_a_policy_puts_it_back(self):
        api = _client(self.admin)
        api.post(f'/api/admin/insurance-policies/{self.policy.id}/remove/',
                 {'reason': 'Wrong document'}, format='json')
        api.post(f'/api/admin/insurance-policies/{self.policy.id}/restore/')

        listing = _client(self.owner).get(f'/api/insurance/?profile_id={self.profile.id}')
        self.assertEqual([p['insurer'] for p in _items(listing)], ['Star Health'])
