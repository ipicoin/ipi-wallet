"""Offline contacts bridge transcripts. No PC/SC service or card is used."""

import contextlib
import hmac
import io
import json
import os
import unittest
from unittest.mock import patch

import card_bridge as bridge

# Independent node:crypto vectors, using the public secp256k1 generator.
PUBLIC = bytes.fromhex(
    "0479be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798"
    "483ada7726a3c4655da4fbfc0e1108a8fd17b448a68554199c47d08ffb10d4b8"
)
OWNER = bytes.fromhex("50929b74c1a04954b78b4b6035e97a5e078a5a0f28ec96d547bfee9ace803ac0")
SALT = bytes(range(16))
KEY = bytes(range(32, 64))
CHALLENGE = bytes(range(64, 96))
NONCE = bytes(range(96, 108))
BLOB = bytes(range(208))
AUTH = [PUBLIC.hex(), SALT.hex(), KEY.hex()]
SELECT_IPI = bytes.fromhex("00a4040007f049504943010100")
GET_KEY = bytes.fromhex("8021000000")
SELECT_CONTACTS = bytes.fromhex("00a4040007f049504941010100")
INFO = bytes.fromhex("8020000000")
GET_CHALLENGE = bytes.fromhex("8032000000")
REQUEST_TAGS = {
    0x40: "834cc35d5733838fa7364a1bdb6e63a06926cbab506ec86a0a06f164411fc7f2",
    0x41: "7784ed0f2ef7d7be01a08b190ac5f5ecd7edb063db5c906559c3d64310ea5c0b",
    0x42: "e6f6d2c98dd95022960e2c154106b9ca469c43c4e3acb0f852f53cb2f1b76084",
}
ACK_TAGS = {
    0x40: "4f4382ea1faf4630731a9bfcfb6af51a29f6b2ed4b46b1ba893c6a4a8495c4f0",
    0x41: "41fd8f113e7855eac19b65a0527b0be71128a92a2faaec9e0c261c3e3ddc3415",
    0x42: "a68591f622f7307faa07627962a86856436feae6fe563c7eaf069126989513f5",
}
READ_TAG = "5d1ca7e269cf4f2a70cf3da13c3caf91a45c4bce3116d5e635f4cb1e75637172"


def metadata(state=1, tries=10, salt=SALT, owner=OWNER, revision=7, version=1):
    return bytes([version, state, tries]) + salt + owner + revision.to_bytes(4, "big")


FACTORY = metadata(state=0, owner=bytes(32), revision=0)


def request(ins):
    slot = 0 if ins == 0x40 else 199
    data = NONCE + (BLOB if ins == 0x41 else b"") + bytes.fromhex(REQUEST_TAGS[ins])
    return bytes([0x80, ins, slot, 0, len(data)]) + data + b"\0"


def ack(ins, slots, revision):
    occupied = sum(1 << slot for slot in slots).to_bytes(25, "little")
    body = revision.to_bytes(4, "big") + occupied
    header = bytes([2, ins, 0 if ins == 0x40 else 199])
    return body + hmac.digest(KEY, header + CHALLENGE + NONCE + body, "sha256")


def read(slot):
    return bytes([0x80, 0x43, slot, 0, 0])


def row(slot):
    return BLOB + hmac.digest(KEY, bytes([3, slot]) + CHALLENGE + NONCE + BLOB, "sha256")


class Connection:
    """A synthetic card with one ordered list of expected commands per session."""

    def __init__(self, commands, atr, log):
        self.commands, self.atr, self.log = commands, atr, log
        self.closed = False

    def connect(self):
        if self.atr is None:
            raise OSError("Empty reader slot")

    def getATR(self):
        return self.atr

    def transmit(self, apdu):
        self.log.append((self, bytes(apdu)))
        if self.closed or not self.commands:
            raise AssertionError("Unexpected APDU or closed session")
        expected, response = self.commands.pop(0)
        if bytes(apdu) != expected:
            raise AssertionError("Unexpected contacts APDU")
        if isinstance(response, Exception):
            raise response
        if isinstance(response, int):
            return [], response >> 8, response & 255
        if isinstance(response, tuple):
            return response
        return list(response), 0x90, 0

    def disconnect(self):
        self.closed = True


class Reader:
    def __init__(self, *commands, atr=b"\x3b\x00", key=PUBLIC, secure=0x9000, contacts=0x9000, name="Test contact"):
        self.commands = [(SELECT_IPI, secure), (GET_KEY, key), (SELECT_CONTACTS, contacts), *commands]
        self.atr = atr
        self.name = name
        self.log, self.connections = [], []

    def __str__(self):
        return self.name

    def createConnection(self):
        session = Connection(self.commands, self.atr, self.log)
        self.connections.append(session)
        return session


class CardContactsTests(unittest.TestCase):
    def setUp(self):
        self.enterContext(patch.dict(os.environ))
        os.environ.pop("IPI_WALLET_READER", None)

    def invoke(self, action, arguments, *readers, raw=None):
        if action == "info":
            for reader in readers:
                reader.commands.insert(0, reader.commands[2])
        self.out, self.err = io.StringIO(), io.StringIO()
        source = io.BytesIO(json.dumps(arguments).encode() if raw is None else raw)
        with patch.object(bridge, "readers", return_value=readers), \
                patch.object(bridge.sys, "argv", ["card_bridge.py", "contacts-" + action]), \
                patch.object(bridge.sys, "stdin", io.TextIOWrapper(source)), \
                patch.object(bridge.secrets, "token_bytes", return_value=NONCE), \
                contextlib.redirect_stdout(self.out), contextlib.redirect_stderr(self.err):
            try:
                bridge.main()
            finally:
                for reader in readers:
                    self.assertTrue(all(c.closed for c in reader.connections))
                    self.assertLessEqual(len({c for c, _ in reader.log}), 1)
        self.assertEqual(self.err.getvalue(), "")
        return json.loads(self.out.getvalue())

    def rejected(self, action, args, *readers, raw=None):
        with self.assertRaises(bridge.ContactsError) as error:
            self.invoke(action, args, *readers, raw=raw)
        self.assertEqual(self.out.getvalue(), "")
        self.assertEqual(self.err.getvalue(), "")
        for value in (PUBLIC, SALT, KEY, BLOB, CHALLENGE, NONCE):
            self.assertNotIn(value.hex(), str(error.exception))
        return str(error.exception)

    def test_only_absent_contacts_select_means_missing(self):
        absent = Reader(contacts=0x6A82)
        self.assertEqual(self.invoke("info", AUTH[:1], absent), {"state": "missing"})
        self.assertEqual([a for _, a in absent.log], [SELECT_CONTACTS, SELECT_IPI, GET_KEY])
        self.rejected("info", AUTH[:1], Reader(contacts=0x6A82, key=PUBLIC[:-1] + b"\0"))
        self.rejected("info", AUTH[:1], Reader(contacts=0x6E00))
        for reader in (Reader(secure=0x6A82), Reader(contacts=0x6985), Reader(contacts=0x6F00),
                       Reader(key=0x6985), Reader(key=PUBLIC[:-1]), Reader(key=PUBLIC[:-1] + b"\0"),
                       Reader(contacts=OSError(KEY.hex())), Reader(atr=None)):
            self.rejected("info", AUTH[:1], reader)
        self.rejected("list", AUTH, Reader(contacts=0x6A82))

    def test_info_state_and_owner_binding(self):
        for state, data, tries, rev in (("factory", FACTORY, 10, 0), ("active", metadata(), 10, 7),
                                        ("blocked", metadata(state=2, tries=0), 0, 7)):
            reader = Reader((INFO, data))
            self.assertEqual(self.invoke("info", AUTH[:1], reader), {
                "state": state, "salt": SALT.hex(), "revision": rev, "tries": tries, "contactless": False,
            })
        for data in (metadata()[:-1], metadata() + b"\0", metadata(version=2), metadata(state=3),
                     metadata(tries=0), metadata(tries=11), metadata(state=2), metadata(owner=bytes(32)),
                     metadata(state=0), metadata(state=0, revision=0)):
            self.rejected("info", AUTH[:1], Reader((INFO, data)))

    def test_follow_get_response_without_replaying_challenge_or_authentication(self):
        response = ack(0x40, [], 7)
        reader = Reader((INFO, metadata()), (GET_CHALLENGE, CHALLENGE),
                        (request(0x40), (list(response[:29]), 0x61, 32)),
                        (bytes.fromhex("00c0000020"), response[29:]))
        self.assertEqual(self.invoke("list", AUTH, reader), {"revision": 7, "rows": []})
        self.assertFalse(reader.commands)
        for bad in (CHALLENGE[:-1], CHALLENGE + b"\0", 0x6985, OSError(KEY.hex())):
            broken = Reader((INFO, metadata()), (GET_CHALLENGE, bad))
            self.rejected("list", AUTH, broken)
            self.assertEqual([a for _, a in broken.log], [SELECT_IPI, GET_KEY, SELECT_CONTACTS, INFO, GET_CHALLENGE])

    def test_contacts_stop_before_commands_when_the_interface_changes(self):
        reader = Reader()
        with patch.object(Connection, "getATR", side_effect=[b"\x3b\x00", b"\x3b\x01"]):
            self.rejected("info", AUTH[:1], reader)
        self.assertFalse(reader.log)

    def test_init_contact_only_and_confirmed_on_same_card(self):
        init = bytes.fromhex("8010000040") + OWNER + KEY
        reader = Reader((INFO, FACTORY), (init, 0x9000), (INFO, metadata(revision=0)))
        self.assertEqual(self.invoke("init", AUTH, Reader(atr=None, name="Empty A"), reader, Reader(atr=None, name="Empty B")), {
            "state": "active", "salt": SALT.hex(), "revision": 0, "tries": 10, "contactless": False,
        })
        self.assertFalse(reader.commands)
        for reply in (FACTORY, metadata(), metadata(revision=0, tries=9), metadata(revision=0, salt=bytes(16)),
                      metadata(revision=0, owner=bytes(32))):
            self.rejected("init", AUTH, Reader((INFO, FACTORY), (init, 0x9000), (INFO, reply)))
        for reader in (Reader((INFO, FACTORY), atr=bytes.fromhex("3b8a8001")), Reader((INFO, metadata())),
                       Reader((INFO, FACTORY), atr=b"")):
            self.rejected("init", AUTH, reader)
            self.assertNotIn(init, [a for _, a in reader.log])

    def test_reject_ambiguous_writes_and_stale_preflight_without_challenge(self):
        for action, args in (("init", AUTH), ("put", AUTH + ["7", "199", BLOB.hex()]),
                             ("delete", AUTH + ["7", "199"])):
            one, two = Reader(), Reader(name="Other reader")
            self.rejected(action, args, one, two)
            self.assertFalse(one.log + two.log)
        for data in (metadata(revision=8), metadata(salt=bytes(16)), metadata(owner=bytes(32)),
                     metadata(state=2, tries=0), FACTORY):
            reader = Reader((INFO, data))
            self.rejected("delete", AUTH + ["7", "199"], reader)
            self.assertEqual(reader.log[-1][1], INFO)

    def test_contactless_never_reads_contacts_metadata_even_with_valid_inputs(self):
        reader = Reader(atr=bytes.fromhex("3b8a800150564a43"))
        self.assertEqual(self.invoke("info", AUTH[:1], reader), {"state": "contactless", "contactless": True})
        self.assertEqual([a for _, a in reader.log], [SELECT_CONTACTS, SELECT_IPI, GET_KEY, SELECT_CONTACTS])
        for action, args in (("init", AUTH), ("list", AUTH), ("put", AUTH + ["7", "199", BLOB.hex()]),
                             ("delete", AUTH + ["7", "199"])):
            reader = Reader((INFO, FACTORY if action == "init" else metadata()), atr=bytes.fromhex("3b8a8001"))
            self.assertIn("contact interface", self.rejected(action, args, reader))
            self.assertEqual([a for _, a in reader.log], [SELECT_IPI, GET_KEY, SELECT_CONTACTS])

    def test_selected_contact_slot_excludes_nfc_before_reads_and_writes(self):
        os.environ["IPI_WALLET_READER"] = "Test contact"
        for reverse in (False, True):
            for action, args, commands, revision in (
                ("info", AUTH[:1], [], 7),
                ("list", AUTH, [(GET_CHALLENGE, CHALLENGE), (request(0x40), ack(0x40, [], 7))], 7),
                ("put", AUTH + ["7", "199", BLOB.hex()],
                 [(GET_CHALLENGE, CHALLENGE), (request(0x41), ack(0x41, [199], 8))], 8),
            ):
                nfc = Reader(atr=bytes.fromhex("3b8a8001"), name="Test NFC")
                contact = Reader((INFO, metadata()), *commands)
                available = [nfc, contact] if reverse else [contact, nfc]
                result = self.invoke(action, args, *available)
                self.assertEqual(result["revision"], revision)
                self.assertFalse(contact.commands)
                self.assertFalse(nfc.connections)

    def test_selected_slot_preserves_owner_salt_and_media_checks(self):
        os.environ["IPI_WALLET_READER"] = "Test contact"
        for selected in (Reader(atr=None), Reader(atr=bytes.fromhex("3b8a8001")),
                         Reader(key=PUBLIC[:-1] + b"\0"), Reader((INFO, metadata(salt=bytes(16)))),
                         Reader((INFO, metadata(owner=bytes(32))))):
            other = Reader(name="Other reader")
            self.rejected("delete", AUTH + ["7", "199"], selected, other)
            self.assertFalse(other.connections)
            self.assertNotIn(GET_CHALLENGE, [a for _, a in selected.log])
        for readers in ([Reader(), Reader()], [Reader(name="Test contact 2")]):
            self.rejected("init", AUTH, *readers)
            self.assertTrue(all(not reader.connections for reader in readers))

    def test_mutations_require_authenticated_revision_and_occupancy(self):
        for ins, action, slots, args in ((0x41, "put", [0, 7, 8, 199], AUTH + ["7", "199", BLOB.hex()]),
                                         (0x42, "delete", [0, 7, 8], AUTH + ["7", "199"])):
            def script(response):
                return Reader((INFO, metadata()), (GET_CHALLENGE, CHALLENGE), (request(ins), response))
            expected = ack(ins, slots, 8)
            self.assertEqual(expected[-32:].hex(), ACK_TAGS[ins])
            self.assertEqual(self.invoke(action, args, script(expected)), {"revision": 8, "slots": slots})
            for bad in (expected[:-1], expected[:29] + bytes(32), ack(ins, slots, 7),
                        ack(ins, slots, 9), ack(ins, set(slots) ^ {199}, 8), OSError(BLOB.hex()), 0x63C9):
                reader = script(bad)
                error = self.rejected(action, args, reader)
                if bad == 0x63C9:
                    self.assertIn("9 attempts remaining", error)
                self.assertEqual(len(reader.log), 6)

    def test_list_reads_only_occupied_slots_and_authenticates_all_rows_before_output(self):
        for slots in ([], [0, 7, 8, 199], list(range(200))):
            response = ack(0x40, slots, 7)
            if len(slots) == 4:
                self.assertEqual(response[-32:].hex(), ACK_TAGS[0x40])
                self.assertEqual(row(199)[-32:].hex(), READ_TAG)
            reader = Reader((INFO, metadata()), (GET_CHALLENGE, CHALLENGE), (request(0x40), response),
                            *((read(i), row(i)) for i in slots))
            self.assertEqual(self.invoke("list", AUTH, reader), {
                "revision": 7, "rows": [{"slot": i, "blob": BLOB.hex()} for i in slots],
            })
            self.assertFalse(reader.commands)
        for bad in (row(0), row(199)[:-1], bytes(208) + row(199)[208:], 0x6985, OSError(KEY.hex())):
            reader = Reader((INFO, metadata()), (GET_CHALLENGE, CHALLENGE),
                            (request(0x40), ack(0x40, [0, 199], 7)), (read(0), row(0)), (read(199), bad))
            self.rejected("list", AUTH, reader)
        for bad in (ack(0x40, [0], 8), ack(0x40, [0], 7)[:29] + bytes(32), 0x63C0):
            reader = Reader((INFO, metadata()), (GET_CHALLENGE, CHALLENGE), (request(0x40), bad))
            self.rejected("list", AUTH, reader)
            self.assertEqual(len(reader.log), 6)

    def test_strict_stdin_validation_before_card_access(self):
        reader = Reader()
        for args in ([], AUTH, AUTH + ["7", "0", "00"], AUTH + ["7", "200", BLOB.hex()],
                     AUTH + ["4294967295", "199", BLOB.hex()], AUTH + ["007", "1", BLOB.hex()],
                     AUTH + ["7", "-1", BLOB.hex()], AUTH + ["7", "1", " " * 416],
                     [PUBLIC.hex(), SALT.hex(), KEY.hex().upper(), "7", "199", BLOB.hex()]):
            self.rejected("put", args, reader)
        for raw in (b"\xff", b"[]x", b"[" + b" " * 8192 + b"]", b"[1]", b"{}"):
            self.rejected("info", [], reader, raw=raw)
        self.assertFalse(reader.connections)


if __name__ == "__main__":
    unittest.main()
