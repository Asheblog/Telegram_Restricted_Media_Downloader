# coding=UTF-8
# Author:Gentlesprite
# Software:PyCharm
# Time:2025/2/25 1:26
# File:client.py
import asyncio
import functools
import inspect
import time
from collections import deque

from datetime import datetime
from hashlib import sha256
from typing import (
    AsyncGenerator,
    Optional,
    Union,
    List,
    Callable
)

import pyrogram
from pyrogram.crypto import aes
from pyrogram.qrlogin import QRLogin
from pyrogram import raw, types, utils
from pyrogram.raw.core import TLObject
from pyrogram.session.session import Result
from pyrogram.session import (
    Auth,
    Session
)
from pyrogram.crypto import mtproto
from pyrogram.errors import (
    FloodPremiumWait,
    FloodWait,
    FileReferenceExpired,
    InternalServerError,
    ServiceUnavailable,
    AuthBytesInvalid,
    BadMsgNotification,
    RPCError,
    CDNFileHashMismatch,
    VolumeLocNotFound
)
from pyrogram.file_id import (
    FileId,
    FileType,
    ThumbnailSource
)
from pyrogram.types import User

from module import (
    console,
    SOFTWARE_SHORT_NAME,
    log,
    __version__
)
from module.core.enums import KeyWord
from module.infra.semaphore import DynamicSemaphore
from module.utils.language import _t

DOWNLOAD_REQUEST_TIMEOUT: float = 60.0


class TelegramRestrictedMediaDownloaderClient(pyrogram.Client):
    download_prefetch_chunks: int = 4

    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        limit = int(getattr(self, 'max_concurrent_transmissions', 1) or 1)
        self.get_file_semaphore = DynamicSemaphore(limit)
        self.save_file_semaphore = DynamicSemaphore(limit)

    def _rebuild_loop_bound_state(self) -> None:
        prev_download = getattr(getattr(self, 'get_file_semaphore', None), 'limit', None)
        prev_upload = getattr(getattr(self, 'save_file_semaphore', None), 'limit', None)
        super_rebuild = getattr(super(), '_rebuild_loop_bound_state', None)
        if callable(super_rebuild):
            super_rebuild()
        fallback = int(getattr(self, 'max_concurrent_transmissions', 1) or 1)
        self.get_file_semaphore = DynamicSemaphore(prev_download or fallback)
        self.save_file_semaphore = DynamicSemaphore(prev_upload or fallback)

    def set_concurrency_limits(
            self,
            download: Optional[int] = None,
            upload: Optional[int] = None,
            prefetch_chunks: Optional[int] = None,
    ) -> None:
        if download is not None:
            value = max(1, int(download))
            self.max_concurrent_transmissions = value
            sem = getattr(self, 'get_file_semaphore', None)
            if hasattr(sem, 'set_limit'):
                sem.set_limit(value)
        if upload is not None:
            value = max(1, int(upload))
            sem = getattr(self, 'save_file_semaphore', None)
            if hasattr(sem, 'set_limit'):
                sem.set_limit(value)
        if prefetch_chunks is not None:
            self.download_prefetch_chunks = max(1, min(8, int(prefetch_chunks)))

    async def stream_media(
            self,
            message,
            limit: int = 0,
            offset: int = 0,
            download_type: Optional[str] = None,
    ):
        if not isinstance(message, str) and getattr(message, 'live_photo', None) is not None:
            from module.core.enums import DownloadType

            if download_type == DownloadType.LIVE_PHOTO:
                media = message.live_photo
            else:
                media = getattr(message, 'photo', None) or message.live_photo
            file_id_obj = FileId.decode(media.file_id)
            file_size = int(getattr(media, 'file_size', 0) or 0)
            if offset < 0:
                if file_size == 0:
                    raise ValueError('Negative offset for live photo requires file_size')
                chunks = (file_size + 1024 * 1024 - 1) // (1024 * 1024)
                offset += chunks
            async for chunk in self.get_file(
                file_id_obj, file_size=file_size, limit=limit, offset=offset
            ):
                yield chunk
            return
        async for chunk in super().stream_media(message=message, limit=limit, offset=offset):
            yield chunk


    async def authorize(self) -> pyrogram.types.User:
        console.print(
            f'Pyrogram is free software and comes with ABSOLUTELY NO WARRANTY. Licensed\n'
            f'under the terms of the {pyrogram.__license__}.')
        console.print(
            f'欢迎使用[#b4009e]{SOFTWARE_SHORT_NAME}[/#b4009e] {__version__} (Pyrogram {pyrogram.__version__})')
        while True:
            try:
                while True:
                    value = console.input('请输入「电话号码」([#6a2c70]电话号码[/#6a2c70]需以[#b83b5e]「+地区」[/#b83b5e]开头!'
                                          '如:[#f08a5d]+86[/#f08a5d][#f9ed69]15000000000[/#f9ed69]):').strip()
                    if not value.startswith('+'):
                        log.warning(f'意外的参数:"{value}",电话号码需以「+地区」开头!')
                        continue
                    if len(value) < 8 or len(value) > 16:
                        log.warning(f'意外的参数:"{value}",电话号码无效!')
                        continue
                    if not value:
                        continue

                    confirm = console.input(
                        f'所输入的「{value}」是否[#B1DB74]正确[/#B1DB74]? - 「y|n」(默认y):').strip().lower()
                    if confirm in ('y', ''):
                        break
                    elif confirm == 'n':
                        continue
                    else:
                        log.warning(f'意外的参数:"{confirm}",支持的参数 - 「y|n」')
                self.phone_number = value
                sent_code = await self.send_code(self.phone_number)
            except pyrogram.errors.BadRequest as e:
                console.print(e.MESSAGE)
                self.phone_number = None
            except (pyrogram.errors.PhoneNumberInvalid, AttributeError) as e:
                self.phone_number = None
                log.error(f'「电话号码」错误,请重新输入!{_t(KeyWord.REASON)}:"{e.MESSAGE}"')
            else:
                break
        if sent_code.type == pyrogram.enums.SentCodeType.SETUP_EMAIL_REQUIRED:
            console.print('需要「设置邮箱」以完成授权。')

            while True:
                try:
                    while True:
                        email = console.input('请输入「邮箱」:')
                        if not email:
                            continue
                        confirm = console.input(f'所输入的「{email}」是否正确? - 「y|n」(默认y):').strip().lower()
                        if confirm in ('y', ''):
                            break
                        elif confirm == 'n':
                            continue
                        else:
                            log.warning(f'意外的参数:"{confirm}",支持的参数 - 「y|n」')
                    await self.invoke(
                        raw.functions.account.SendVerifyEmailCode(
                            purpose=raw.types.EmailVerifyPurposeLoginSetup(
                                phone_number=self.phone_number,
                                phone_code_hash=sent_code.phone_code_hash,
                            ),
                            email=email,
                        )
                    )

                    email_code = console.input('请输入「验证码」:')

                    email_sent_code = await self.invoke(
                        raw.functions.account.VerifyEmail(
                            purpose=raw.types.EmailVerifyPurposeLoginSetup(
                                phone_number=self.phone_number,
                                phone_code_hash=sent_code.phone_code_hash,
                            ),
                            verification=raw.types.EmailVerificationCode(code=email_code),
                        )
                    )

                    if isinstance(email_sent_code, raw.types.account.EmailVerifiedLogin):
                        if isinstance(email_sent_code.sent_code, raw.types.auth.SentCodePaymentRequired):
                            raise pyrogram.errors.Unauthorized(
                                'You need to pay for or purchase premium to continue authorization '
                                'process, which is currently not supported by Pyrogram.'
                            )
                except pyrogram.errors.BadRequest as e:
                    console.print(e.MESSAGE)
                else:
                    break

        else:
            sent_code_descriptions = {
                pyrogram.enums.SentCodeType.APP: 'Telegram app',
                pyrogram.enums.SentCodeType.SMS: 'SMS',
                pyrogram.enums.SentCodeType.CALL: 'phone call',
                pyrogram.enums.SentCodeType.FLASH_CALL: 'phone flash call',
                pyrogram.enums.SentCodeType.FRAGMENT_SMS: 'Fragment SMS',
                pyrogram.enums.SentCodeType.EMAIL_CODE: 'email code'
            }

            console.print(
                f'[#f08a5d]「验证码」[/#f08a5d]已通过[#f9ed69]「{sent_code_descriptions[sent_code.type]}」[/#f9ed69]发送。')

        while True:
            if not self.phone_code:
                self.phone_code = console.input('请输入收到的[#f08a5d]「验证码」[/#f08a5d]:').strip()

            try:
                signed_in = await self.sign_in(self.phone_number, sent_code.phone_code_hash, self.phone_code)
            except pyrogram.errors.BadRequest as e:
                console.print(e.MESSAGE)
                self.phone_code = None
            except pyrogram.errors.SessionPasswordNeeded as _:
                console.print(
                    '当前登录账号设置了[#f08a5d]「两步验证」[/#f08a5d],需要提供两步验证的[#f9ed69]「密码」[/#f9ed69]。')

                while True:
                    console.print('密码提示:{}'.format(await self.get_password_hint()))

                    if not self.password:
                        self.password = console.input(
                            '输入[#f08a5d]「两步验证」[/#f08a5d]的[#f9ed69]「密码」[/#f9ed69](为空代表[#FF4689]忘记密码[/#FF4689]):',
                            password=self.hide_password).strip()

                    try:
                        if not self.password:
                            confirm = console.input(
                                '所输入的[#f08a5d]「恢复密码」[/#f08a5d]是否正确? - 「y|n」(默认y):').strip().lower()
                            if confirm in ('y', ''):
                                email_pattern = await self.send_recovery_code()
                                console.print(
                                    f'[#f08a5d]「恢复代码」[/#f08a5d]已发送到邮箱[#f9ed69]「{email_pattern}」[/#f9ed69]。')

                                while True:
                                    recovery_code = console.input('请输入[#f08a5d]「恢复代码」[/#f08a5d]:').strip()

                                    try:
                                        return await self.recover_password(recovery_code)
                                    except pyrogram.errors.BadRequest as e:
                                        console.print(e.MESSAGE)
                                    except Exception as _:
                                        console.print_exception()
                                        raise
                            else:
                                self.password = None
                        else:
                            return await self.check_password(self.password)
                    except pyrogram.errors.BadRequest as e:
                        console.print(e.MESSAGE)
                        self.password = None
            else:
                break

        if isinstance(signed_in, pyrogram.types.User):
            return signed_in

        while True:
            first_name = console.input('输入[#f08a5d]「名字」[/#f08a5d]:').strip()
            last_name = console.input('输入[#f9ed69]「姓氏」[/#f9ed69](为空代表跳过): ').strip()

            try:
                signed_up = await self.sign_up(
                    self.phone_number,
                    sent_code.phone_code_hash,
                    first_name,
                    last_name
                )
            except pyrogram.errors.BadRequest as e:
                console.print(e.MESSAGE)
            else:
                break

        if isinstance(signed_in, pyrogram.types.TermsOfService):
            console.print('\n' + signed_in.text + '\n')
            await self.accept_terms_of_service(signed_in.id)

        return signed_up

    async def authorize_qr(self, except_ids: List[int] = []) -> "User":
        import qrcode
        qr_login = QRLogin(self, except_ids)
        await qr_login.recreate()

        qr = qrcode.QRCode(version=1)

        while True:
            try:
                console.print(
                    'Pyrogram is free software and comes with ABSOLUTELY NO WARRANTY. Licensed\n'
                    f'under the terms of the {pyrogram.__license__}.\n'
                    f'欢迎使用[#b4009e]{SOFTWARE_SHORT_NAME}[/#b4009e] {__version__} (Pyrogram {pyrogram.__version__})\n'
                    '请扫描[#6a2c70]「二维码」[/#6a2c70]登录\n'
                    '[#b83b5e]Settings(设置)[/#b83b5e] -> [#f08a5d]Devices(设备)[/#f08a5d] -> [#f9ed69]Link Desktop Device(关联桌面设备)[/#f9ed69]'
                )

                qr.clear()
                qr.add_data(qr_login.url)
                qr.print_ascii(tty=True)
                log.info('Waiting for QR code being scanned.')

                signed_in = await qr_login.wait()

                if signed_in:
                    log.info(f'Logged in successfully as {signed_in.full_name}')
                    return signed_in
            except asyncio.TimeoutError:
                log.info('Recreating QR code.')
                await qr_login.recreate()
            except pyrogram.errors.SessionPasswordNeeded as e:
                console.print(e.MESSAGE)

                while True:
                    console.print('密码提示:{}'.format(await self.get_password_hint()))

                    if not self.password:
                        self.password = console.input(
                            '输入[#f08a5d]「两步验证」[/#f08a5d]的[#f9ed69]「密码」[/#f9ed69](为空代表[#FF4689]忘记密码[/#FF4689]):',
                            password=self.hide_password).strip()

                    try:
                        if not self.password:
                            confirm = console.input(
                                '所输入的[#f08a5d]「恢复密码」[/#f08a5d]是否正确? - 「y|n」(默认y):').strip().lower()

                            if confirm in ('y', ''):
                                email_pattern = await self.send_recovery_code()
                                console.print(
                                    f'[#f08a5d]「恢复代码」[/#f08a5d]已发送到邮箱[#f9ed69]「{email_pattern}」[/#f9ed69]。')

                                while True:
                                    recovery_code = console.input('请输入[#f08a5d]「恢复代码」[/#f08a5d]:').strip()

                                    try:
                                        return await self.recover_password(recovery_code)
                                    except pyrogram.errors.BadRequest as e:
                                        console.print(e.MESSAGE)
                                    except Exception as e:
                                        log.exception(e)
                                        raise
                            else:
                                self.password = None
                        else:
                            return await self.check_password(self.password)
                    except pyrogram.errors.BadRequest as e:
                        console.print(e.MESSAGE)
                        self.password = None
                else:
                    break

    async def authorize_webui(self, auth_provider) -> pyrogram.types.User:
        import asyncio as _asyncio
        from module.utils.qr_support import generate_qr_svg_data_url

        def _wait():
            return _asyncio.to_thread(auth_provider.wait_for_input)

        async def _wait_input_cancellable(gen=None) -> dict:
            while True:
                if gen is not None and hasattr(auth_provider, 'current_wait_generation'):
                    if auth_provider.current_wait_generation() != gen:
                        return {}
                if gen is not None:
                    try:
                        val = await _asyncio.to_thread(
                            auth_provider.wait_for_input, 0.5, generation=gen
                        )
                    except TypeError:
                        val = await _asyncio.to_thread(auth_provider.wait_for_input, 0.5)
                else:
                    val = await _asyncio.to_thread(auth_provider.wait_for_input, 0.5)
                if val is not None:
                    return val

        async def _complete_2fa_password(hint: str) -> pyrogram.types.User:
            self.password = None
            while True:
                auth_provider.set_step(
                    auth_provider.STEP_PASSWORD,
                    '当前账号已设置「两步验证」，请输入密码',
                    hint=f'密码提示: {hint}' if hint else '未设置密码提示'
                )
                if not self.password:
                    input_data = await _wait()
                    self.password = str(input_data.get('password', '')).strip()

                if not self.password:
                    auth_provider.set_step(
                        auth_provider.STEP_RECOVERY_CODE,
                        '请输入恢复代码'
                    )
                    try:
                        email_pattern = await self.send_recovery_code()
                        auth_provider.set_step(
                            auth_provider.STEP_RECOVERY_CODE,
                            f'恢复代码已发送到邮箱「{email_pattern}」',
                            hint=f'邮箱: {email_pattern}'
                        )
                    except Exception:
                        pass

                    input_data = await _wait()
                    recovery_code = str(input_data.get('recovery_code', '')).strip()
                    try:
                        return await self.recover_password(recovery_code)
                    except pyrogram.errors.BadRequest as e:
                        auth_provider.set_error(str(e.MESSAGE))
                        continue
                    except Exception as e:
                        auth_provider.set_error(str(e))
                        continue
                else:
                    try:
                        return await self.check_password(self.password)
                    except pyrogram.errors.BadRequest as e:
                        auth_provider.set_error(str(e.MESSAGE))
                        self.password = None
                        continue

        async def _run_qr_flow():
            from pyrogram.qrlogin import QRLogin

            self.password = None
            qr_login = QRLogin(self, [])
            try:
                await qr_login.recreate()
            except Exception as e:
                auth_provider.set_error(str(e))
                return 'switch_phone'

            while True:
                qr_image = generate_qr_svg_data_url(qr_login.url)
                expires_at = getattr(qr_login, 'expires', None) or (time.time() + 30)
                auth_provider.set_qr(
                    qr_login.url,
                    qr_image,
                    '请使用 Telegram 手机端扫描二维码：设置 → 设备 → 关联桌面设备',
                    expires_at=expires_at,
                )
                wait_qr = _asyncio.create_task(qr_login.wait(timeout=30))
                wait_gen = (
                    auth_provider.current_wait_generation()
                    if hasattr(auth_provider, 'current_wait_generation')
                    else None
                )
                wait_input = _asyncio.create_task(_wait_input_cancellable(wait_gen))
                try:
                    done, _ = await _asyncio.wait(
                        {wait_qr, wait_input},
                        return_when=_asyncio.FIRST_COMPLETED,
                    )
                finally:
                    if hasattr(auth_provider, 'cancel_waiters'):
                        auth_provider.cancel_waiters()
                    for pending_task in (wait_qr, wait_input):
                        if not pending_task.done():
                            pending_task.cancel()
                            try:
                                await pending_task
                            except (_asyncio.CancelledError, Exception):
                                pass

                if wait_qr in done:
                    try:
                        result = wait_qr.result()
                    except (_asyncio.TimeoutError, pyrogram.errors.AuthTokenExpired):
                        try:
                            await qr_login.recreate()
                        except Exception as e:
                            auth_provider.set_error(str(e))
                        continue
                    except pyrogram.errors.SessionPasswordNeeded:
                        hint = ''
                        try:
                            hint = await self.get_password_hint()
                        except Exception:
                            pass
                        return await _complete_2fa_password(hint)
                    except pyrogram.errors.BadRequest as e:
                        auth_provider.set_error(str(getattr(e, 'MESSAGE', e)))
                        try:
                            await qr_login.recreate()
                        except Exception as recreate_error:
                            auth_provider.set_error(str(recreate_error))
                        continue
                    except Exception as e:
                        auth_provider.set_error(str(e))
                        return None
                    if isinstance(result, pyrogram.types.User):
                        return result
                    return result if result is not None else None

                if wait_input in done:
                    input_data = wait_input.result() or {}
                    mode = str(input_data.get('mode') or '').strip().lower()
                    action = str(input_data.get('action') or '').strip().lower()
                    if mode == 'phone':
                        return 'switch_phone'
                    if action == 'refresh_qr' or mode == 'qr':
                        try:
                            await qr_login.recreate()
                        except Exception as e:
                            auth_provider.set_error(str(e))
                        continue
                    return 'switch_phone'
                continue

        while True:
            sent_code = None
            self.phone_code = None
            self.password = None
            while True:
                auth_provider.set_step(auth_provider.STEP_PHONE, '请输入电话号码（需以+地区号开头，如 +8615000000000），或切换为扫码登录')
                input_data = await _wait()
                mode = str(input_data.get('mode') or '').strip().lower()
                if mode == 'qr':
                    break
                phone = str(input_data.get('phone', '')).strip()

                if not phone.startswith('+'):
                    auth_provider.set_error('电话号码需以「+地区」开头！')
                    continue
                if len(phone) < 8 or len(phone) > 16:
                    auth_provider.set_error('电话号码无效！')
                    continue

                self.phone_number = phone
                try:
                    sent_code = await self.send_code(self.phone_number)
                except pyrogram.errors.BadRequest as e:
                    auth_provider.set_error(str(e.MESSAGE))
                    self.phone_number = None
                    continue
                except (pyrogram.errors.PhoneNumberInvalid, AttributeError) as e:
                    auth_provider.set_error(f'电话号码错误: {getattr(e, "MESSAGE", str(e))}')
                    self.phone_number = None
                    continue
                else:
                    break

            if sent_code is None:
                qr_result = await _run_qr_flow()
                if isinstance(qr_result, pyrogram.types.User):
                    return qr_result
                if qr_result == 'switch_phone':
                    continue
                if qr_result is not None:
                    return qr_result
                continue

            sent_code_descriptions = {
                pyrogram.enums.SentCodeType.APP: 'Telegram App',
                pyrogram.enums.SentCodeType.SMS: 'SMS',
                pyrogram.enums.SentCodeType.CALL: '电话',
                pyrogram.enums.SentCodeType.FLASH_CALL: 'Flash Call',
                pyrogram.enums.SentCodeType.FRAGMENT_SMS: 'Fragment SMS',
                pyrogram.enums.SentCodeType.EMAIL_CODE: '邮箱验证码'
            }
            code_type_desc = sent_code_descriptions.get(sent_code.type, str(sent_code.type))

            while True:
                if not self.phone_code:
                    auth_provider.set_step(
                        auth_provider.STEP_CODE,
                        f'验证码已通过「{code_type_desc}」发送',
                        code_type=code_type_desc
                    )
                    input_data = await _wait()
                    self.phone_code = str(input_data.get('code', '')).strip()

                try:
                    signed_in = await self.sign_in(
                        self.phone_number,
                        sent_code.phone_code_hash,
                        self.phone_code
                    )
                except pyrogram.errors.BadRequest as e:
                    auth_provider.set_error(str(e.MESSAGE))
                    self.phone_code = None
                    continue
                except pyrogram.errors.SessionPasswordNeeded as _:
                    hint = ''
                    try:
                        hint = await self.get_password_hint()
                    except Exception:
                        pass
                    return await _complete_2fa_password(hint)
                else:
                    break

            if isinstance(signed_in, pyrogram.types.User):
                return signed_in

            while True:
                auth_provider.set_step(auth_provider.STEP_SIGNUP, '请输入名字和姓氏以完成注册')
                input_data = await _wait()
                first_name = str(input_data.get('first_name', '')).strip()
                last_name = str(input_data.get('last_name', '')).strip()

                try:
                    signed_up = await self.sign_up(
                        self.phone_number,
                        sent_code.phone_code_hash,
                        first_name,
                        last_name
                    )
                except pyrogram.errors.BadRequest as e:
                    auth_provider.set_error(str(e.MESSAGE))
                    continue
                else:
                    break

            if isinstance(signed_in, pyrogram.types.TermsOfService):
                await self.accept_terms_of_service(signed_in.id)

            return signed_up

    async def get_chat_history(
            self: pyrogram.Client,
            chat_id: Union[int, str],
            limit: int = 0,
            min_id: int = 0,
            max_id: int = 0,
            offset: int = 0,
            offset_id: int = 0,
            offset_date: datetime = utils.zero_datetime(),
            reverse: bool = False,
    ) -> Optional[AsyncGenerator["types.Message", None]]:
        # https://github.com/tangyoha/telegram_media_downloader/blob/master/module/get_chat_history_v2.py
        current = 0
        total = limit or (1 << 31) - 1
        limit = min(100, total)

        while True:
            messages = await get_chunk(
                client=self,
                chat_id=chat_id,
                limit=limit,
                offset=offset,
                min_id=min_id,
                max_id=max_id + 1 if max_id else 0,
                from_message_id=offset_id,
                from_date=offset_date,
                reverse=reverse,
            )

            if not messages:
                return

            offset_id = messages[-1].id + (1 if reverse else 0)

            for message in messages:
                yield message

                current += 1

                if current >= total:
                    return

    async def get_session(
            self,
            dc_id: Optional[int] = None,
            is_media: Optional[bool] = False,
            is_cdn: Optional[bool] = False,
            business_connection_id: Optional[str] = None,
            export_authorization: Optional[bool] = True,
            server_address: Optional[str] = None,
            port: Optional[int] = None,
            temporary: Optional[bool] = False
    ) -> "Session":
        if not dc_id:
            dc_id = await self.storage.dc_id()

        if business_connection_id:
            dc_id = self.business_connections.get(business_connection_id)

            if dc_id is None:
                connection = await self.session.invoke(
                    raw.functions.account.GetBotBusinessConnection(
                        connection_id=business_connection_id
                    )
                )

                dc_id = self.business_connections[business_connection_id] = connection.updates[0].connection.dc_id

        is_current_dc = await self.storage.dc_id() == dc_id

        if not temporary and is_current_dc and not is_media:
            if getattr(self, 'session', None) is None:
                raise ConnectionError('Client is not connected')
            return self.session

        sessions = self.media_sessions if is_media else self.sessions

        if not temporary and sessions.get(dc_id):
            return sessions[dc_id]

        if not server_address or not port:
            dc_option = await self.get_dc_option(dc_id, is_media=is_media, ipv6=self.ipv6, is_cdn=is_cdn)

            server_address = server_address or dc_option.ip_address
            port = port or dc_option.port

        if is_media:
            auth_key = (await self.get_session(dc_id)).auth_key
        else:
            if not is_current_dc:
                auth_key = await Auth(
                    self,
                    dc_id,
                    server_address,
                    port,
                    await self.storage.test_mode()
                ).create()
            else:
                auth_key = await self.storage.auth_key()

        session = TelegramRestrictedMediaDownloaderSession(
            self,
            dc_id,
            server_address,
            port,
            auth_key,
            await self.storage.test_mode(),
            is_media=is_media
        )

        if not temporary:
            sessions[dc_id] = session

        await session.start()

        if not is_current_dc and export_authorization:
            for _ in range(3):
                exported_auth = await self.invoke(
                    raw.functions.auth.ExportAuthorization(
                        dc_id=dc_id
                    )
                )

                try:
                    await session.invoke(
                        raw.functions.auth.ImportAuthorization(
                            id=exported_auth.id,
                            bytes=exported_auth.bytes
                        )
                    )
                except AuthBytesInvalid:
                    continue
                else:
                    break
            else:
                await session.stop()
                raise AuthBytesInvalid

        return session

    async def get_file(
            self,
            file_id: FileId,
            file_size: int = 0,
            limit: int = 0,
            offset: int = 0,
            progress: Callable = None,
            progress_args: tuple = ()
    ) -> AsyncGenerator[bytes, None]:
        async with self.get_file_semaphore:
            file_type = file_id.file_type

            if file_type == FileType.CHAT_PHOTO:
                if file_id.chat_id > 0:
                    peer = raw.types.InputPeerUser(
                        user_id=file_id.chat_id,
                        access_hash=file_id.chat_access_hash
                    )
                else:
                    if file_id.chat_access_hash == 0:
                        peer = raw.types.InputPeerChat(
                            chat_id=-file_id.chat_id
                        )
                    else:
                        peer = raw.types.InputPeerChannel(
                            channel_id=utils.get_channel_id(file_id.chat_id),
                            access_hash=file_id.chat_access_hash
                        )

                location = raw.types.InputPeerPhotoFileLocation(
                    peer=peer,
                    photo_id=file_id.media_id,
                    big=file_id.thumbnail_source == ThumbnailSource.CHAT_PHOTO_BIG
                )
            elif file_type == FileType.PHOTO:
                location = raw.types.InputPhotoFileLocation(
                    id=file_id.media_id,
                    access_hash=file_id.access_hash,
                    file_reference=file_id.file_reference,
                    thumb_size=file_id.thumbnail_size
                )
            else:
                location = raw.types.InputDocumentFileLocation(
                    id=file_id.media_id,
                    access_hash=file_id.access_hash,
                    file_reference=file_id.file_reference,
                    thumb_size=file_id.thumbnail_size
                )

            current = 0
            total = abs(limit) or (1 << 31) - 1
            chunk_size = 1024 * 1024
            offset_bytes = abs(offset) * chunk_size

            dc_id = file_id.dc_id

            try:
                session = await self.get_session(dc_id, is_media=True)

                async def fetch_part(part_offset: int):
                    return await session.invoke(
                        raw.functions.upload.GetFile(
                            location=location,
                            offset=part_offset,
                            limit=chunk_size
                        ),
                        timeout=DOWNLOAD_REQUEST_TIMEOUT,
                        sleep_threshold=30
                    )

                r = await fetch_part(offset_bytes)

                if isinstance(r, raw.types.upload.File):
                    prefetch = max(1, min(8, int(getattr(self, 'download_prefetch_chunks', 4) or 1)))
                    prefetch_end = offset_bytes + total * chunk_size
                    if file_size:
                        prefetch_end = min(prefetch_end, file_size)
                    next_offset = offset_bytes + chunk_size
                    pending: deque = deque()

                    try:
                        while True:
                            chunk = r.bytes
                            finished = len(chunk) < chunk_size or current + 1 >= total

                            if not finished and prefetch > 1:
                                while len(pending) < prefetch and next_offset < prefetch_end:
                                    pending.append(asyncio.create_task(fetch_part(next_offset)))
                                    next_offset += chunk_size

                            yield chunk

                            current += 1
                            offset_bytes += chunk_size

                            if progress:
                                func = functools.partial(
                                    progress,
                                    min(offset_bytes, file_size)
                                    if file_size != 0
                                    else offset_bytes,
                                    file_size,
                                    *progress_args
                                )

                                if inspect.iscoroutinefunction(progress):
                                    await func()
                                else:
                                    await self.loop.run_in_executor(self.executor, func)

                            if finished:
                                break

                            if prefetch > 1:
                                r = (
                                    await pending.popleft()
                                    if pending
                                    else await fetch_part(offset_bytes)
                                )
                            else:
                                r = await fetch_part(offset_bytes)
                    finally:
                        if pending:
                            for task in pending:
                                task.cancel()
                            await asyncio.gather(*pending, return_exceptions=True)

                elif isinstance(r, raw.types.upload.FileCdnRedirect):

                    cdn_session = await self.get_session(dc_id, is_cdn=True, temporary=True)

                    try:
                        while True:
                            r2 = await cdn_session.invoke(
                                raw.functions.upload.GetCdnFile(
                                    file_token=r.file_token,
                                    offset=offset_bytes,
                                    limit=chunk_size
                                ),
                                timeout=DOWNLOAD_REQUEST_TIMEOUT
                            )

                            if isinstance(r2, raw.types.upload.CdnFileReuploadNeeded):
                                try:
                                    await session.invoke(
                                        raw.functions.upload.ReuploadCdnFile(
                                            file_token=r.file_token,
                                            request_token=r2.request_token
                                        )
                                    )
                                except VolumeLocNotFound:
                                    break
                                else:
                                    continue

                            chunk = r2.bytes

                            # https://core.telegram.org/cdn#decrypting-files
                            decrypted_chunk = await self.loop.run_in_executor(
                                self.executor,
                                aes.ctr256_decrypt,
                                chunk,
                                r.encryption_key,
                                bytearray(r.encryption_iv[:-4] + (offset_bytes // 16).to_bytes(4, "big"))
                            )

                            hashes = await session.invoke(
                                raw.functions.upload.GetCdnFileHashes(
                                    file_token=r.file_token,
                                    offset=offset_bytes
                                )
                            )

                            # https://core.telegram.org/cdn#verifying-files
                            def _check_all_hashes():
                                for i, h in enumerate(hashes):
                                    cdn_chunk = decrypted_chunk[h.limit * i: h.limit * (i + 1)]
                                    CDNFileHashMismatch.check(
                                        h.hash == sha256(cdn_chunk).digest(),
                                        "h.hash == sha256(cdn_chunk).digest()"
                                    )

                            await self.loop.run_in_executor(self.executor, _check_all_hashes)

                            yield decrypted_chunk

                            current += 1
                            offset_bytes += chunk_size

                            if progress:
                                func = functools.partial(
                                    progress,
                                    min(offset_bytes, file_size) if file_size != 0 else offset_bytes,
                                    file_size,
                                    *progress_args
                                )

                                if inspect.iscoroutinefunction(progress):
                                    await func()
                                else:
                                    await self.loop.run_in_executor(self.executor, func)

                            if len(chunk) < chunk_size or current >= total:
                                break
                    except Exception as e:
                        raise e
                    finally:
                        await cdn_session.stop()
            except pyrogram.StopTransmission:
                raise
            except (FloodWait, FloodPremiumWait):
                raise
            except FileReferenceExpired:
                raise
            except AuthBytesInvalid:
                raise
            except Exception as e:
                log.exception(e)


async def get_chunk(
        *,
        client: pyrogram.Client,
        chat_id: Union[int, str],
        limit: int = 0,
        offset: int = 0,
        min_id: int = 0,
        max_id: int = 0,
        from_message_id: int = 0,
        from_date: datetime = utils.zero_datetime(),
        reverse: bool = False
):
    from_message_id = from_message_id or (1 if reverse else 0)
    messages = await utils.parse_messages(
        client,
        await client.invoke(
            raw.functions.messages.GetHistory(
                peer=await client.resolve_peer(chat_id),
                offset_id=from_message_id,
                offset_date=utils.datetime_to_timestamp(from_date),
                add_offset=offset * (-1 if reverse else 1) - (limit if reverse else 0),
                limit=limit,
                max_id=max_id,
                min_id=min_id,
                hash=0,
            ),
            sleep_threshold=60,
        ),
        replies=0,
    )

    if reverse:
        messages.reverse()

    return messages


class TelegramRestrictedMediaDownloaderSession(Session):
    START_TIMEOUT = 10
    WAIT_TIMEOUT = 20
    SLEEP_THRESHOLD = 10
    MAX_RETRIES = 15
    RETRY_DELAY = 1

    async def invoke(
            self,
            query: TLObject,
            retries: int = MAX_RETRIES,
            timeout: float = WAIT_TIMEOUT,
            sleep_threshold: float = SLEEP_THRESHOLD,
            retry_delay: float = RETRY_DELAY
    ):
        try:
            await asyncio.wait_for(self.is_started.wait(), self.WAIT_TIMEOUT)
        except asyncio.TimeoutError:
            pass

        if isinstance(
                query, (raw.functions.InvokeWithoutUpdates, raw.functions.InvokeWithTakeout)
        ):
            inner_query = query.query
        else:
            inner_query = query
        reconnect_delay: int = 5
        max_reconnect_delay: int = 60
        query_name = '.'.join(inner_query.QUALNAME.split('.')[1:])
        while True:
            for attempt in range(1, retries + 1):
                try:
                    return await self.send(query, timeout=timeout)
                except (FloodWait, FloodPremiumWait) as e:
                    amount = e.value

                    if amount > sleep_threshold >= 0:
                        raise
                    log.info(
                        '[%s] Waiting for %s seconds before continuing (required by "%s")',
                        self.client.name,
                        amount,
                        query_name,
                    )
                    console.log(
                        f'[{self.client.name}]请求频繁,"{query_name}"要求等待{amount}秒后继续运行。',
                        style='#FF4689'
                    )

                    await asyncio.sleep(amount)
                except (OSError, InternalServerError, ServiceUnavailable, ConnectionError) as e:
                    log.info(
                        '[%s] Retrying "%s" due to: %s', attempt, query_name, str(e) or repr(e)
                    )
                    console.log(
                        f'[{attempt}/{retries}]由于"{str(e) or repr(e)}"导致无法调用"{query_name}",正在尝试重连。',
                        style='#FF4689'
                    )
                    if not self.is_started.is_set():
                        try:
                            await asyncio.wait_for(self.is_started.wait(), self.WAIT_TIMEOUT)
                        except asyncio.TimeoutError:
                            pass

                    await asyncio.sleep(retry_delay)

            wait_time: int = min(reconnect_delay, max_reconnect_delay)
            log.error(f'经{retries}次尝试后仍无法调用"{query_name}",请检查网络环境,等待{wait_time}秒后重新尝试。')
            await asyncio.sleep(wait_time)
            console.log(f'已等待{wait_time}秒,重新尝试重连。', style='#B1DB74')
            if reconnect_delay < max_reconnect_delay:
                reconnect_delay += 5

    async def send(
            self,
            data: TLObject,
            wait_response: bool = True,
            timeout: float = WAIT_TIMEOUT
    ):
        message = await self.msg_factory.create(data)
        msg_id = message.msg_id

        # kurigram 2.2.27+ 的 _stop() 在清空 results 前会给等待者写入 exception 并唤醒，
        # 必须持有局部引用，避免字典项被移除后丢失结果或异常。
        pending_result = None
        if wait_response:
            pending_result = Result()
            self.results[msg_id] = pending_result

        log.debug('Sent: %s', message)

        current_salt_fn = getattr(self, '_current_salt', None)
        salt = (
            current_salt_fn(self.client.server_time)
            if callable(current_salt_fn)
            else self.salt
        )
        try:
            loop = asyncio.get_running_loop()
        except RuntimeError:
            loop = self.client.loop

        payload = await loop.run_in_executor(
            self.connection.protocol.crypto_executor,
            mtproto.pack,
            message,
            salt,
            self.session_id,
            self.auth_key,
            self.auth_key_id
        )

        try:
            await self.connection.send(payload)
            if pending_result is not None:
                try:
                    await asyncio.wait_for(pending_result.event.wait(), timeout)
                except asyncio.TimeoutError:
                    pass
        except OSError as e:
            raise e
        finally:
            self.results.pop(msg_id, None)

        if pending_result is not None:
            if getattr(pending_result, 'exception', None) is not None:
                raise pending_result.exception

            result = pending_result.value

            if result is None:
                raise TimeoutError('请求超时')

            if isinstance(result, raw.types.RpcError):
                if isinstance(
                        data, (raw.functions.InvokeWithoutUpdates, raw.functions.InvokeWithTakeout)
                ):
                    data = data.query

                RPCError.raise_it(result, type(data))

            if isinstance(result, raw.types.BadMsgNotification):
                e_code: int = result.error_code

                if e_code in (16, 17):
                    log.error(
                        '%s: %s', BadMsgNotification.__name__, BadMsgNotification(e_code)
                    )
                    raise BadMsgNotification(e_code)

                log.warning(
                    '%s: %s (code %s), retrying...',
                    BadMsgNotification.__name__,
                    BadMsgNotification(e_code),
                    e_code
                )
                raise ConnectionError(f'BadMsgNotification code {e_code}: {BadMsgNotification(e_code)}')
            if isinstance(result, raw.types.BadServerSalt):
                if not callable(current_salt_fn):
                    self.salt = result.new_server_salt
                return await self.send(data, wait_response, timeout)

            return result
        return None
